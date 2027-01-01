import { Unicode11Addon } from "@xterm/addon-unicode11";
import type { IUnicodeVersionProvider, Terminal } from "@xterm/xterm";
import { rollingDrop, type TmuxGrid } from "./tmux-grid";

// Use the same Unicode table as the renderer. xterm exposes registration,
// but no getter for the active provider. The addon only needs this registry.
function cellWidths() {
  let table: IUnicodeVersionProvider;
  const unicode = { register(provider: IUnicodeVersionProvider) { table = provider; } };
  new Unicode11Addon().activate({ unicode } as Terminal);
  return (code: number) => code < 127 ? 1 : table.wcwidth(code);
}
const widthOf = cellWidths();

// gridLines has already removed every escape except SGR. Slice the original
// string so styling, indentation and zero-width characters stay intact.
function appendRow(out: string[], text: string, cols: number, caret: number) {
  let start = 0, x = 0, sourceX = 0;
  let position: { x: number; row: number } | undefined;
  for (let i = 0; i < text.length;) {
    const code = text.codePointAt(i)!;
    if (code === 27) {
      const end = text.indexOf("m", i);
      i = end < 0 ? i + 1 : end + 1;
      continue;
    }
    const width = widthOf(code);
    if (x + width > cols) {
      out.push(text.slice(start, i));
      start = i;
      x = 0;
    }
    if (caret >= sourceX && caret < sourceX + width) {
      position = { row: out.length, x: x + caret - sourceX };
    }
    x += width;
    sourceX += width;
    i += code > 0xffff ? 2 : 1;
  }
  out.push(text.slice(start));
  // tmux can trim blanks up to the cursor, including the entire last row.
  if (caret >= sourceX) {
    const end = x + caret - sourceX;
    const row = out.length - 1 + Math.floor(end / cols);
    while (out.length <= row) out.push("");
    position = { row, x: end % cols };
  }
  return position;
}

export type GridLayout = {
  lines: string[];
  grid: TmuxGrid;
  starts?: number[];
  // Only retain the last physical frame. The caret can add blank continuations.
  source?: string[];
  caretRow?: number;
};
export type ReadingPosition = { line: number; column: number };

// Relate the first visible line to the original capture. One entry per
// physical row is enough, even if a line has many continuations.
export function readPosition(layout: GridLayout, row: number): ReadingPosition {
  if (!layout.starts) return { line: row, column: 0 };
  const line = Math.max(0, layout.starts.findLastIndex((start) => start <= row));
  return { line, column: (row - layout.starts[line]) * layout.grid.cols };
}

export function displayRow({ starts, grid, lines }: GridLayout, pos: ReadingPosition) {
  if (!starts) return pos.line;
  const start = starts[pos.line] ?? lines.length;
  const end = starts[pos.line + 1] ?? lines.length;
  return Math.min(end - 1, start + Math.floor(pos.column / grid.cols));
}

// A new capture can prepend history or drop older rows. Use neighboring
// lines to disambiguate repeated text without saving a copy of the pane.
export function relocateReading(
  before: string[], after: string[], pos: ReadingPosition,
  previous?: TmuxGrid["cursor"], current?: TmuxGrid["cursor"],
): ReadingPosition {
  const added = after.length - before.length;
  // A redraw of the live prompt can race a page request. Compare just
  // immutable history when both captures report the same physical grid.
  const live = previous?.historyLines != null && previous.historyLines === current?.historyLines &&
    previous.rows === current.rows ? current.rows : 0;
  const history = before.length - live;
  if (added > 0 && history > 0 && before.every((row, i) => i >= history || row === after[i + added])) {
    return { line: pos.line + added, column: pos.column };
  }
  const text = before[pos.line];
  let line = Math.min(pos.line, after.length - 1);
  let best = -1;
  for (let i = 0; i < after.length; i++) {
    if (after[i] !== text) continue;
    let score = 0;
    for (const n of [-2, -1, 1, 2]) {
      if (before[pos.line + n] !== undefined && before[pos.line + n] === after[i + n]) score++;
    }
    if (score > best || (score === best && Math.abs(i - pos.line) < Math.abs(line - pos.line))) {
      best = score;
      line = i;
    }
    if (score === 4 && i >= pos.line) break;
  }
  return { line, column: pos.column };
}

// Wraps depend only on row text and width, except for the old and new
// caret rows. Reuse slices without measuring Unicode cells a second time.
function copyWrappedRow(out: string[], previous: GridLayout | undefined, i: number, text: string) {
  if (!previous?.starts || i === previous.caretRow || previous.source?.[i] !== text) return false;
  const end = previous.starts[i + 1] ?? previous.lines.length;
  for (let j = previous.starts[i]; j < end; j++) out.push(previous.lines[j]);
  return true;
}

function rowShift(source: string[] | undefined, lines: string[]) {
  if (!source || source[0] === lines[0]) return 0;
  return Math.max(0, rollingDrop(source, lines));
}

export function reflowGrid(lines: string[], grid: TmuxGrid, cols: number, previous?: GridLayout): GridLayout {
  if (cols < 2 || cols === grid.cols) return { lines, grid };
  if (cols > grid.cols) return { lines, grid: { ...grid, cols } };
  const { cursor } = grid;
  const first = lines.length - cursor.rows;
  const caretRow = cursor.visible ? first + cursor.y : -1;
  const reuse = previous?.grid.cols === cols ? previous : undefined;
  const shift = rowShift(reuse?.source, lines);
  const output: string[] = [];
  const starts: number[] = [];
  let history = 0;
  let position: { row: number; x: number } | undefined;
  for (let i = 0; i < lines.length; i++) {
    starts.push(output.length);
    if (i === first) history = output.length;
    if (i !== caretRow && copyWrappedRow(output, reuse, i + shift, lines[i])) continue;
    const at = appendRow(output, lines[i], cols, i === caretRow ? cursor.x : -1);
    if (at) position = at;
  }
  const visual = { ...cursor, rows: output.length - history,
    x: position?.x ?? 0, y: (position?.row ?? history) - history, visible: !!position && first >= 0 };
  return { lines: output, starts, source: lines, caretRow, grid: { ...grid, cols, cursor: visual } };
}
