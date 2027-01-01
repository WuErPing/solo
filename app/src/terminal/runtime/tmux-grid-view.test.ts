/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Terminal } from "@xterm/xterm";
import { connectGrid } from "./tmux-grid-view";
import type { TmuxGrid } from "./tmux-grid";

const grid: TmuxGrid = {
  mode: "terminal", cols: 40, editing: false, blocked: false,
  cursor: { x: 4, y: 1, rows: 3, visible: true, alternate: false, inMode: false,
    blocked: false, program: "vim", panePid: 12 },
};

function setup() {
  const root = document.createElement("div");
  const screen = document.createElement("div");
  root.append(screen);
  screen.className = "xterm-screen";
  root.getBoundingClientRect = () => new DOMRect(0, 0, 320, 120);
  screen.getBoundingClientRect = () => new DOMRect(-root.scrollLeft, 0, 400, 120);
  let frame = () => {};
  let resize = () => {};
  let scroll = () => {};
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("requestAnimationFrame", (fn: () => void) => { frame = fn; return 1; });
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  const term = {
    element: root, options: { disableStdin: false }, rows: 6, cols: 40, buffer: { active: { baseY: 0, viewportY: 0 } },
    focus: vi.fn(), blur: vi.fn(), scrollToLine: vi.fn((_line: number) => {}), scrollToBottom: vi.fn(), hasSelection: () => false,
    onScroll: (fn: () => void) => { scroll = fn; return { dispose: vi.fn() }; },
    onResize: (fn: () => void) => { resize = fn; return { dispose: vi.fn() }; },
  };
  const write = vi.fn((_text: string, done: () => void) => done());
  const view = connectGrid(root, term as unknown as Terminal, write);
  const input = { grid, text: "ready\n$   \n\n", onTap: vi.fn(), onPaste: vi.fn(), onAnchor: vi.fn() };
  view.update(input);
  function pointer(name: string, x = 0) {
    const event = new MouseEvent("pointer" + name, { clientX: x, bubbles: true });
    Object.defineProperties(event, { isPrimary: { value: true }, pointerId: { value: 1 } });
    screen.dispatchEvent(event);
  }
  return { root, term, view, write, input, pointer, frame: () => frame(), resize: () => resize(), scroll: () => scroll() };
}

describe("tmux grid interaction", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("requests a page once at the top and releases history on return, skipping hidden caret layout", () => {
    const { term, input, view, scroll, frame, root } = setup();
    const onHistory = vi.fn();
    const read = vi.spyOn(root, "getBoundingClientRect");
    view.update({ ...input, text: "line\n".repeat(100), onHistory });
    term.buffer.active.baseY = 94;
    for (const viewportY of [60, 20, 3, 2, 0]) {
      term.buffer.active.viewportY = viewportY;
      scroll();
      frame();
    }
    expect(read).not.toHaveBeenCalled();
    expect(onHistory.mock.calls).toEqual([["older"]]);
    view.jumpToLatest();
    expect(onHistory.mock.calls).toEqual([["older"], ["latest"]]);
    view.dispose();
  });

  it("keeps focus when a rolling blank row consumes the wire sentinel", () => {
    const { input, term, view } = setup();
    const onMiss = vi.fn();
    const editing = { ...input, grid: { ...grid, editing: true }, onMiss };
    view.update({ ...editing, hash: "1", text: "a\nb\n\n" });
    term.blur.mockClear();
    view.update({ ...editing, hash: "2", text: "", patch: {
      base: "1", drop: 1, keep: 3, rows: [""], tail: 0,
    } });
    expect(onMiss).not.toHaveBeenCalled();
    expect(term.blur).not.toHaveBeenCalled();
    view.dispose();
  });

  it("applies ordered patches while a write is pending and paints only the latest frame", () => {
    const { input, view, write } = setup();
    const commits: (() => void)[] = [];
    write.mockClear().mockImplementation((_text, done) => { commits.push(done); });
    view.update({ ...input, text: "a\nb\nc\n", hash: "1" });
    for (const n of [2, 3, 4]) {
      view.update({ ...input, hash: String(n), text: "", patch: {
        base: String(n - 1), drop: 0, keep: 2, tail: 1, rows: [String(n)],
      } });
    }
    expect(write).toHaveBeenCalledOnce();
    commits.shift()!();
    expect(write).toHaveBeenCalledTimes(2);
    expect(write.mock.calls.at(-1)?.[0]).toContain("4");
    commits.shift()!();
    const miss = vi.fn();
    view.update({ ...input, text: "", hash: "6", patch: { base: "5", drop: 0, keep: 1, rows: [], tail: 1 }, onMiss: miss });
    expect(miss).toHaveBeenCalledOnce();
    expect(write).toHaveBeenCalledTimes(2);
    view.dispose();
  });

  it("does not focus on a drag, copy selection, or when viewing history", () => {
    const { pointer, term, view, input } = setup();
    expect(term.options.disableStdin).toBe(true);
    pointer("down"); pointer("move", 15); pointer("up");
    pointer("down"); pointer("cancel"); pointer("up");
    term.buffer.active.baseY = 3;
    pointer("down"); pointer("up");
    term.buffer.active.viewportY = 3;
    term.hasSelection = () => true;
    pointer("down"); pointer("up");
    expect(input.onTap).not.toHaveBeenCalled();
    term.hasSelection = () => false;
    pointer("down"); pointer("up");
    expect(input.onTap).toHaveBeenCalledOnce();
    expect(term.focus).toHaveBeenCalledOnce();
    expect(term.options.disableStdin).toBe(false);
    view.dispose();
    pointer("down"); pointer("up");
    expect(input.onTap).toHaveBeenCalledOnce();
  });

  it("lets the native focus request open Android input after the first tap", () => {
    vi.stubGlobal("navigator", { userAgent: "Android; wv" });
    const { input, view, term, pointer } = setup();
    pointer("down"); pointer("up");
    expect(input.onTap).toHaveBeenCalledOnce();
    expect(term.focus).not.toHaveBeenCalled();
    expect(term.options.disableStdin).toBe(true);
    // Android can synthesize mousedown on xterm's still-read-only input.
    const textarea = document.createElement("textarea");
    textarea.readOnly = true;
    document.body.append(textarea);
    Object.assign(term, { textarea });
    textarea.focus();
    term.blur.mockClear();
    view.update({ ...input, grid: { ...grid, editing: true } });
    expect(term.blur).toHaveBeenCalledOnce();
    expect(term.options.disableStdin).toBe(false);
    textarea.remove();
    view.dispose();
  });

  it("tracks cursor-only changes and resizes without refocusing or re-emitting the same anchor", () => {
    const { input, view, root, frame, resize, write, term } = setup();
    frame();
    expect(input.onAnchor).toHaveBeenLastCalledWith({ x: 40, y: 20, height: 20 });
    view.update(input);
    frame();
    expect(input.onAnchor).toHaveBeenCalledOnce();
    expect(write).toHaveBeenCalledOnce();
    view.update({ ...input, grid: { ...grid, cursor: { ...grid.cursor, x: 15 } } });
    frame();
    expect(input.onAnchor).toHaveBeenLastCalledWith({ x: 150, y: 20, height: 20 });
    term.rows = 1;
    resize();
    frame();
    expect(input.onAnchor).toHaveBeenLastCalledWith(null);
    view.update({ ...input, grid: { ...grid, editing: true } });
    expect(term.scrollToLine).toHaveBeenCalled();
    expect(term.focus).not.toHaveBeenCalled();
    view.dispose();
    expect(root.querySelector("[aria-hidden]")).toBeNull();
  });

  it("reflows at the measured width and restores the physical cursor without touching the draft", () => {
    const { input, view, frame, resize, write, term } = setup();
    const text = "1234567890\n> abcdefghijk\n\n";
    view.update({ ...input, text, grid: { ...grid, cursor: { ...grid.cursor, x: 11 } } });
    term.cols = 8;
    resize();
    frame();
    expect(write.mock.calls.at(-1)?.[0]).toContain("12345678\r\n90\r\n> abcdef\r\nghijk");
    expect(input.onAnchor).toHaveBeenLastCalledWith({ x: 150, y: 60, height: 20 });
    term.cols = 40;
    resize();
    frame();
    expect(write.mock.calls.at(-1)?.[0]).toContain("1234567890\r\n> abcdefghijk");
    expect(input.onAnchor).toHaveBeenLastCalledWith({ x: 110, y: 20, height: 20 });
    expect(input.onTap).not.toHaveBeenCalled();
    view.dispose();
  });

  it("holds the same history line across widths and follows the bottom after jumping back", () => {
    const { term, input, view, resize, scroll } = setup();
    const buffer = term.buffer.active;
    const text = Array.from({ length: 20 }, (_, row) => String(row).padStart(12, "0")).join("\n");
    view.update({ ...input, text });
    buffer.baseY = 14;
    buffer.viewportY = 4;
    scroll();
    term.cols = 6;
    buffer.baseY = 34;
    resize();
    expect(term.scrollToLine).toHaveBeenLastCalledWith(8);
    buffer.viewportY = 9; // Second visual line of physical row 4.
    scroll();
    term.cols = 40;
    buffer.baseY = 14;
    resize();
    expect(term.scrollToLine).toHaveBeenLastCalledWith(4);
    buffer.viewportY = 4;
    term.cols = 6;
    buffer.baseY = 34;
    resize();
    expect(term.scrollToLine).toHaveBeenLastCalledWith(9);
    buffer.viewportY = buffer.baseY;
    scroll();
    term.scrollToLine.mockClear();
    term.cols = 40;
    resize();
    expect(term.scrollToLine).not.toHaveBeenCalled();
    view.dispose();
  });

  it("keeps the same content when older lines are added or scrollback advances", () => {
    const { term, input, view, scroll } = setup();
    const lines = Array.from({ length: 24 }, (_, i) => "line " + i);
    const update = (from: number) => {
      term.buffer.active.baseY = 18 - from;
      view.update({ ...input, text: lines.slice(from).join("\n") });
    };
    update(5);
    term.buffer.active.viewportY = 3;
    scroll();
    update(0);
    expect(term.scrollToLine).toHaveBeenLastCalledWith(8);
    term.buffer.active.viewportY = 8;
    view.update({ ...input, text: [...lines.slice(3), "a", "b", "c"].join("\n") });
    expect(term.scrollToLine).toHaveBeenLastCalledWith(5);
    view.dispose();
  });

  it("clears reading intent even when Fit already shows the whole pane", () => {
    const { term, input, view, resize, scroll } = setup();
    view.update({ ...input, text: "abc\n".repeat(18) });
    term.buffer.active = { viewportY: 3, baseY: 12 };
    scroll();
    term.rows = 30;
    term.buffer.active = { viewportY: 0, baseY: 0 };
    resize();
    view.jumpToLatest();
    term.rows = 6;
    term.buffer.active = { viewportY: 12, baseY: 12 };
    resize();
    expect(term.scrollToLine).not.toHaveBeenCalled();
    view.dispose();
  });

  it("does not mistake automatic caret tracking for reading history", () => {
    const { term, input, view, scroll } = setup();
    term.buffer.active = { viewportY: 16, baseY: 16 };
    term.scrollToLine.mockImplementation((line) => {
      term.buffer.active.viewportY = line;
      scroll();
    });
    for (const y of [2, 4]) {
      view.update({ ...input, text: "abc\n".repeat(22), grid: { ...grid, editing: true,
        cursor: { ...grid.cursor, rows: 20, y } } });
    }
    expect(term.scrollToLine).toHaveBeenLastCalledWith(3);
    view.dispose();
  });

  it("keeps clipboard events local and filters terminal queries from redraws", () => {
    const { input, view, root, write } = setup();
    const paste = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(paste, "clipboardData", { value: { getData: () => "echo 1\necho 2" } });
    root.dispatchEvent(paste);
    expect(paste.defaultPrevented).toBe(true);
    expect(input.onPaste).toHaveBeenCalledWith("echo 1\necho 2");
    view.update({ ...input, text: "ready\n\x1b[6n\x1b[34mblue\n\n" });
    expect(write.mock.calls.at(-1)?.[0]).not.toContain("\x1b[6n");
    expect(write.mock.calls.at(-1)?.[0]).toContain("\x1b[34mblue");
    view.dispose();
  });
});
