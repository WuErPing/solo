import type { TmuxCursor } from "@server/generated/protocol-schemas";
import { diffSnapshots } from "./snapshot-diff";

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

// CUP addresses the live viewport, never the scrollback. Repaint the history
// only when it actually changes, even if the remote cursor moves on each key.
export function gridWrite(before: string[] | null, next: string[], rows: number, cursor: TmuxCursor) {
  const offset = Math.max(0, next.length - rows);
  const sameHistory = before && before.length === next.length &&
    before.slice(0, offset).every((line, i) => line === next[i]);
  const diff = sameHistory && diffSnapshots(before.slice(offset).join("\n"), next.slice(offset).join("\n"));
  const repaint = diff && !diff.fullRewrite ? diff.patch ?? "" :
    "\x1b[3J\x1b[H\x1b[0m" + next.join("\r\n") + "\x1b[J";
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
