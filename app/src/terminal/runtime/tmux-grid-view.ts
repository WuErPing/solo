import type { PaneDelta } from "@/hooks/tmux-frame";
import { reflowGrid, readPosition, relocateReading, displayRow, type ReadingPosition, type GridLayout } from "./tmux-reflow";
import type { Terminal } from "@xterm/xterm";
import { cursorRow, gridAnchor, gridLines, gridWrite, isTap, type TmuxGrid, type GridAnchor } from "./tmux-grid";

// The local benchmark opts in before navigation. No content or identifiers
// are recorded, and normal sessions allocate no samples.
declare global {
  interface Window {
    __soloGridStats?: { writes: number; coalesced: number; misses: number; lastCommit: number };
  }
}

interface Input {
  grid: TmuxGrid;
  text: string;
  hash?: string;
  patch?: PaneDelta;
  onMiss?: () => void;
  onHistory?: (edge: "older" | "latest") => void;
  onTap?: () => void;
  onPaste?: (text: string) => void;
  onAnchor?: (anchor: GridAnchor | null) => void;
}

function showsCaret(grid: TmuxGrid, row: number, rows: number) {
  return grid.cursor.visible && !grid.cursor.inMode && row >= 0 && row < rows;
}

// tmux ends captures with a newline. The wire format counts its empty
// sentinel, while xterm stores physical rows without that final sentinel.
function patchLines(source: string[], patch: PaneDelta) {
  const { drop, keep, tail, rows } = patch;
  if (drop + keep + tail > source.length + 1 || rows.some(row => row.includes("\n"))) return;
  const inserted = rows.length ? gridLines(rows.join("\n") + "\n") : [];
  if (tail) return [...source.slice(drop, drop + keep), ...inserted, ...source.slice(source.length + 1 - tail)];
  const result = [...source.slice(drop, drop + keep), ...inserted];
  if (drop + keep === source.length + 1) result.splice(keep - 1, 0, "");
  if (result.pop() === "") return result;
}

// This runs in the DOM surface. Only changes to the measured caret position
// cross the WebView bridge. Drafts and IME composition stay native.
export function connectGrid(root: HTMLElement, term: Terminal, write: (text: string, done: () => void) => void) {
  const stats = window.__soloGridStats;
  const android = /Android/i.test(navigator.userAgent);
  let input: Input | undefined;
  let source: string[] = [];
  let layout: GridLayout | undefined;
  let reading: ReadingPosition | null = null;
  let nearTop = false;
  let requested = false;
  const scrollbackLimit = term.options.scrollback ?? 10_000;
  let painting = false;
  let terminated = false;
  let pending: { force: boolean; changed: boolean } | undefined;
  let visibleRows = term.rows;
  let painted = "";
  let lastAnchor = "";
  let disposed = false;
  let frame = 0;
  let pointer: { id: number; x: number; y: number; time: number } | undefined;
  const marker = document.createElement("div");
  marker.setAttribute("aria-hidden", "true");
  marker.style.cssText = "position:absolute;pointer-events:none;width:2px;z-index:3;display:none";
  root.appendChild(marker);

  function measure() {
    frame = 0;
    if (!input || !layout || disposed) return;
    const { lines, grid } = layout;
    const buffer = term.buffer.active;
    const row = cursorRow(lines.length, grid.cursor, term.rows) + buffer.baseY - buffer.viewportY;
    const screen = showsCaret(grid, row, term.rows) && term.element?.querySelector(".xterm-screen");
    const anchor = screen && term.cols === grid.cols && lines.length >= grid.cursor.rows ?
      gridAnchor(grid, row, term.rows, screen.getBoundingClientRect(), root.getBoundingClientRect()) : null;
    if (!anchor && lastAnchor === "null") return;
    marker.style.display = anchor && (!input.grid.editing || input.grid.mode === "terminal") ? "block" : "none";
    if (anchor) {
      marker.style.left = (anchor.x + root.scrollLeft) + "px";
      marker.style.top = anchor.y + "px";
      marker.style.height = anchor.height + "px";
      marker.style.background = term.options.theme?.cursor || "#76dcff";
    }
    const key = JSON.stringify(anchor);
    if (key !== lastAnchor) {
      lastAnchor = key;
      input.onAnchor?.(anchor);
    }
  }
  function schedule() {
    if (!frame && !disposed) frame = requestAnimationFrame(measure);
  }
  function nextRows(next: Input) {
    if (!next.patch) return gridLines(next.text);
    if (terminated && input?.hash === next.patch.base) return patchLines(source, next.patch);
  }
  function releaseHistory(force = false) {
    if (force || requested) input?.onHistory?.("latest");
    requested = nearTop = false;
  }
  function checkHistory(viewportY: number) {
    if (!reading) return releaseHistory();
    if (viewportY <= 4 && !nearTop && !input?.grid.cursor.alternate) {
      requested = true;
      input?.onHistory?.("older");
    }
    nearTop = viewportY <= 4;
  }
  // xterm emits scroll events while resizing and clearing the buffer as
  // well as on user input. Only save a position for a committed layout.
  function remember() {
    schedule();
    if (painting || !layout || term.cols !== layout.grid.cols || term.rows !== visibleRows) return;
    const { baseY, viewportY } = term.buffer.active;
    const skipped = Math.max(0, layout.lines.length - term.rows - baseY);
    reading = viewportY < baseY ? readPosition(layout, skipped + viewportY) : null;
    checkHistory(viewportY);
  }
  function commit(paintedLayout: GridLayout) {
    if (disposed || layout !== paintedLayout) return;
    if (stats) {
      stats.lastCommit = performance.now();
      stats.writes++;
    }
    if (pending) {
      const next = pending;
      pending = undefined;
      painting = false;
      render(next.force, next.changed);
      if (painting) return;
      if (layout !== paintedLayout) return;
    }
    if (reading) {
      const buffer = term.buffer.active;
      const skipped = Math.max(0, layout.lines.length - term.rows - buffer.baseY);
      const target = Math.max(0, Math.min(buffer.baseY, displayRow(layout, reading) - skipped));
      if (target !== buffer.viewportY) term.scrollToLine(target);
      if (target > 4) nearTop = false;
    }
    painting = false;
    follow();
  }
  function jumpToLatest() {
    reading = null;
    releaseHistory(true);
    term.scrollToBottom();
    schedule();
  }
  function follow() {
    if (!input || !layout || disposed) return;
    const { lines, grid } = layout;
    const buffer = term.buffer.active;
    const offset = cursorRow(lines.length, grid.cursor, term.rows);
    if (!reading && input.grid.editing && grid.cursor.visible && offset < 0) {
      const pending = painting;
      painting = true;
      term.scrollToLine(Math.max(0, buffer.baseY + offset - Math.floor(term.rows / 2)));
      painting = pending;
    }
    schedule();
  }
  function render(force = false, changed = false) {
    if (!input || disposed) return;
    if (painting) {
      if (stats && pending) stats.coalesced++;
      pending = { force: force || !!pending?.force, changed: changed || !!pending?.changed };
      return;
    }
    const { grid } = input;
    const key = [term.cols, term.rows, grid.cols, grid.cursor.x, grid.cursor.y, grid.cursor.rows, grid.cursor.visible, grid.cursor.inMode].join("/");
    if (force || key !== painted || changed) {
      const previous = layout?.lines ?? null;
      layout = reflowGrid(source, grid, term.cols, layout);
      const output = gridWrite(force ? null : previous, layout.lines, term.rows, layout.grid.cursor);
      painted = key;
      visibleRows = term.rows;
      painting = true;
      // Let xterm evict the same rows as the bounded tmux window when
      // appending. Never leave dropped lines accessible above the anchor.
      const limit = Math.min(scrollbackLimit, Math.max(0, layout.lines.length - term.rows));
      if (term.options.scrollback !== limit) term.options.scrollback = limit;
      const current = layout;
      write(output, () => commit(current));
    } else schedule();
  }
  function setInput(enabled: boolean) {
    if (term.options.disableStdin === !enabled) return;
    if (enabled && android && term.textarea === document.activeElement && !input?.grid.editing) term.blur();
    term.options.disableStdin = !enabled;
    if (!enabled) term.blur();
  }
  function down(event: PointerEvent) {
    pointer = undefined;
    if (!event.isPrimary || event.button !== 0 || !input || input.grid.blocked) return;
    if (event.target instanceof Element && event.target.closest("a,[role=scrollbar]")) return;
    pointer = { id: event.pointerId, x: event.clientX, y: event.clientY, time: event.timeStamp };
  }
  function move(event: PointerEvent) {
    if (pointer && !isTap(event.clientX - pointer.x, event.clientY - pointer.y, event.timeStamp - pointer.time)) {
      pointer = undefined;
    }
  }
  function cancel() { pointer = undefined; }
  function up(event: PointerEvent) {
    move(event);
    const start = pointer;
    cancel();
    if (!input || input.grid.blocked || !start || start.id !== event.pointerId || term.hasSelection()) return;
    if (term.buffer.active.viewportY < term.buffer.active.baseY && !input.grid.editing) return;
    // On Android the synthesized mouse event can focus xterm's read-only
    // textarea before the WebView has an input connection. Let the native
    // focus request run after the editable props arrive instead.
    if (input.grid.mode === "terminal" && (!android || input.grid.editing)) {
      setInput(true);
      term.focus();
    }
    input.onTap?.();
  }
  // Clipboard data never goes through xterm's raw keystroke path. A
  // multi-line paste can otherwise become several shell submissions.
  function paste(event: ClipboardEvent) {
    event.preventDefault();
    event.stopPropagation();
    input?.onPaste?.(event.clipboardData?.getData("text/plain") ?? "");
  }
  function shortcut(event: KeyboardEvent) {
    if (event.ctrlKey && event.key.toLowerCase() === "v") {
      // Keep the browser's paste event and bypass the generic Ctrl+V handler.
      event.stopPropagation();
    }
  }
  root.addEventListener("paste", paste, true);
  root.addEventListener("keydown", shortcut, true);
  root.addEventListener("pointerdown", down, true);
  root.addEventListener("pointermove", move, true);
  root.addEventListener("pointercancel", cancel, true);
  root.addEventListener("pointerup", up, true);
  root.addEventListener("scroll", schedule);
  const scroll = term.onScroll(remember);
  const resize = term.onResize(() => render(true));
  const observer = new ResizeObserver(schedule);
  observer.observe(root);
  return {
    jumpToLatest,
    update(next: Input) {
      const opening = !input?.grid.editing && next.grid.editing;
      const changed = next.hash ? input?.hash !== next.hash : input?.text !== next.text;
      if (changed) {
        const lines = nextRows(next);
        if (!lines) {
          if (stats) stats.misses++;
          term.options.disableStdin = true;
          next.onMiss?.();
          return;
        }
        terminated = !!next.patch || next.text.endsWith("\n");
        if (reading) reading = relocateReading(source, lines, reading, input?.grid.cursor, next.grid.cursor);
        source = lines;
      }
      setInput(next.grid.mode === "terminal" && next.grid.editing && !next.grid.blocked);
      input = next;
      if (opening) jumpToLatest();
      render(false, changed);
      if (opening) follow();
    },
    dispose() {
      disposed = true;
      term.options.scrollback = scrollbackLimit;
      if (frame) cancelAnimationFrame(frame);
      marker.remove();
      observer.disconnect();
      root.removeEventListener("paste", paste, true);
      root.removeEventListener("keydown", shortcut, true);
      scroll.dispose();
      resize.dispose();
      root.removeEventListener("pointerdown", down, true);
      root.removeEventListener("pointermove", move, true);
      root.removeEventListener("pointercancel", cancel, true);
      root.removeEventListener("pointerup", up, true);
      root.removeEventListener("scroll", schedule);
    },
  };
}
