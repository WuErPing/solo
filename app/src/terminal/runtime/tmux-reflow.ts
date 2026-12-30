import { Unicode11Addon } from "@xterm/addon-unicode11";
import type { IUnicodeVersionProvider, Terminal } from "@xterm/xterm";
import type { TmuxGrid } from "./tmux-grid";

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

export function reflowGrid(lines: string[], grid: TmuxGrid, cols: number) {
  if (cols < 2 || cols === grid.cols) return { lines, grid };
  if (cols > grid.cols) return { lines, grid: { ...grid, cols } };
  const { cursor } = grid;
  const first = lines.length - cursor.rows;
  const output: string[] = [];
  let history = 0;
  let position: { row: number; x: number } | undefined;
  for (let i = 0; i < lines.length; i++) {
    if (i === first) history = output.length;
    const caret = cursor.visible && i === first + cursor.y ? cursor.x : -1;
    const at = appendRow(output, lines[i], cols, caret);
    if (at) position = at;
  }
  const visual = { ...cursor, rows: output.length - history,
    x: position?.x ?? 0, y: (position?.row ?? history) - history, visible: !!position && first >= 0 };
  return { lines: output, grid: { ...grid, cols, cursor: visual } };
}
