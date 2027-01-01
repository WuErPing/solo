import type { TmuxCursor } from "@server/generated/protocol-schemas";

export type EntryMode = "terminal" | "compose" | "ai";
export type GridAnchor = { x: number; y: number; height: number };
export type TmuxGrid = {
  cursor: TmuxCursor;
  cols: number;
  mode: EntryMode;
  editing: boolean;
  blocked: boolean;
};

// capture-pane terminates every physical line, including the last empty row.
export function gridLines(text: string) {
  // Keep only SGR escapes. In particular terminal queries must never
  // generate onData replies while the user types during an async repaint.
  const safe = text.replace(/\x1b\[[0-9:;]*m|[\x00-\x09\x0b-\x1f\x7f-\x9f]/g,
    (match) => match.length === 1 ? "" : match);
  return safe.replace(/\n$/, "").split("\n");
}

export function cursorRow(lines: number, cursor: TmuxCursor, rows: number) {
  return lines - cursor.rows + cursor.y - Math.max(0, lines - rows);
}

// SGR can span wrapped rows. Recover the style at a patch boundary from
// the preceding rows, stopping at the most recent full reset.
function styleAt(lines: string[], start: number) {
  const styles: string[] = [];
  for (let i = start - 1; i >= 0; i--) {
    if (!lines[i].includes("\x1b")) continue;
    const codes = lines[i].match(/\x1b\[[0-9:;]*m/g) ?? [];
    for (let j = codes.length - 1; j >= 0; j--) {
      if (codes[j] === "\x1b[0m" || codes[j] === "\x1b[m") return styles.reverse().join("");
      styles.push(codes[j]);
    }
  }
  return styles.reverse().join("");
}

// Verify the whole overlap before using a terminal scroll. A short or
// ambiguous match can never replace a different historical row.
export function rollingDrop(before: string[], next: string[], minimum = 3) {
  if (next.length < before.length) return -1;
  const limit = Math.min(256, before.length - minimum);
  for (let drop = next.length === before.length ? 1 : 0; drop <= limit; drop++) {
    if (before[drop] !== next[0] || before.at(-1) !== next[before.length - drop - 1]) continue;
    let i = drop;
    while (i < before.length && before[i] === next[i - drop]) i++;
    if (i === before.length) return drop;
  }
  return -1;
}

function appendRows(before: string[], next: string[], rows: number) {
  if (before.length < rows || rows < 1) return;
  const drop = rollingDrop(before, next);
  if (drop < 0 || styleAt(before, drop)) return;
  const start = before.length - drop;
  return "\x1b[" + rows + ";1H\x1b[0m" + styleAt(next, start) + "\r\n" + next.slice(start).join("\r\n");
}

// CUP can only address the live viewport. Rewrite from the first changed
// row through its continuations so a change in color propagates as well.
function repaintRows(before: string[] | null, next: string[], rows: number) {
  const offset = Math.max(0, next.length - rows);
  if (before && before.length === next.length) {
    const first = next.findIndex((line, i) => line !== before[i]);
    if (first < 0) return "";
    if (first >= offset) {
      const move = "\x1b[" + (first - offset + 1) + ";1H";
      return move + "\x1b[0m\x1b[J" + styleAt(next, first) + next.slice(first).join("\r\n");
    }
  }
  const append = before && appendRows(before, next, rows);
  if (append) return append;
  return "\x1b[3J\x1b[0m\x1b[H\x1b[2J" + next.join("\r\n");
}

export function gridWrite(before: string[] | null, next: string[], rows: number, cursor: TmuxCursor) {
  const repaint = repaintRows(before, next, rows);
  const row = cursorRow(next.length, cursor, rows);
  const position = row < 0 ? "" : "\x1b[" + (row + 1) + ";" + (cursor.x + 1) + "H";
  return "\x1b[?25l" + repaint + position;
}

export function gridAnchor(grid: TmuxGrid, row: number, rows: number,
  screen: Pick<DOMRect, "left" | "top" | "width" | "height">,
  root: Pick<DOMRect, "left" | "top" | "width" | "height">): GridAnchor | null {
  if (!grid.cursor.visible || grid.cursor.inMode || row < 0 || row >= rows || !grid.cols) return null;
  const height = screen.height / rows;
  const x = screen.left - root.left + grid.cursor.x * screen.width / grid.cols;
  const y = screen.top - root.top + row * height;
  if (x < 0 || y < 0 || x >= root.width || y >= root.height || height < 1) return null;
  return { x: Math.round(x), y: Math.round(y), height: Math.round(height) };
}

export function isTap(dx: number, dy: number, duration: number) {
  return duration <= 400 && Math.hypot(dx, dy) < 8;
}
