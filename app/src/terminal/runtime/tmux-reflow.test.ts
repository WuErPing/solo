import { describe, expect, it, vi } from "vitest";
import { Terminal } from "@xterm/headless";
import { gridWrite, type TmuxGrid } from "./tmux-grid";
import { reflowGrid, relocateReading } from "./tmux-reflow";

const grid: TmuxGrid = {
  cursor: { x: 5, y: 1, rows: 3, visible: true, alternate: false, inMode: false, blocked: false, panePid: 123, program: "bash" },
  cols: 80, mode: "compose", editing: false, blocked: false,
};

describe("tmux local wrap", () => {
  it("preserves the exact prepend offset even when both pages begin with blanks", () => {
    const before = ["", "", "", "live"];
    const after = [...Array<string>(199).fill(""), "old", ...before];
    expect(relocateReading(before, after, { line: 0, column: 0 })).toEqual({ line: 200, column: 0 });
    after[after.length - 1] = "updated prompt";
    const cursor = { ...grid.cursor, historyLines: 350, rows: 1 };
    expect(relocateReading(before, after, { line: 0, column: 0 }, cursor, cursor)).toEqual({ line: 200, column: 0 });
  });

  it("keeps the xterm buffer and cursor exact across repeated one-line scrolls", async () => {
    const term = new Terminal({ cols: 80, rows: 3, scrollback: 197, allowProposedApi: true });
    let last: string[] | null = null;
    try {
      for (let i = 0; i < 25; i++) {
        const lines = Array.from({ length: 200 }, (_, j) => "行 " + (i + j));
        const out = gridWrite(last, lines, 3, grid.cursor);
        await new Promise<void>(resolve => term.write(out, resolve));
        const buf = term.buffer.active;
        expect(buf.length).toBe(200);
        expect(buf.getLine(0)?.translateToString(true)).toBe(lines[0]);
        expect(buf.getLine(199)?.translateToString(true)).toBe(lines[199]);
        expect([buf.cursorX, buf.cursorY]).toEqual([5, 1]);
        last = lines;
      }
    } finally { term.dispose(); }
  });

  it("reuses wrapped rows without retaining caret padding or stale text across frames", () => {
    const rows = ["\x1b[31m12345中\x1b[0m", "hello", "$", ""];
    const previous = reflowGrid(rows, { ...grid, cursor: { ...grid.cursor, x: 17 } }, 4);
    const captures = [rows, [...rows.slice(0, 1), "changed", "$", ""], ["new top", ...rows], rows.slice(1)];
    const measure = vi.spyOn(String.prototype, "codePointAt");
    const updated = reflowGrid([...rows], grid, 4, previous);
    const calls = measure.mock.calls.length;
    measure.mockRestore();
    expect(calls).toBe(1);
    expect(updated.lines).toEqual(reflowGrid(rows, grid, 4).lines);
    for (const lines of captures) {
      for (const cols of [4, 7, 80, 90]) {
        for (const cursor of [grid.cursor, { ...grid.cursor, y: 0 }, { ...grid.cursor, visible: false }]) {
          const next = { ...grid, cursor };
          expect(reflowGrid(lines, next, cols, previous)).toEqual(reflowGrid(lines, next, cols));
        }
      }
    }
  });

  it("preserves ANSI and indentation, counts CJK as two cells and keeps combining marks with their base", () => {
    const source = ["history", "  abc中e\u0301文", "\x1b[31m12345中文\x1b[0m", "last row"];
    const result = reflowGrid(source, grid, 6);
    expect(result.lines).toEqual(["histor", "y", "  abc", "中e\u0301文", "\x1b[31m12345", "中文\x1b[0m", "last r", "ow"]);
    expect(result.grid.cursor).toMatchObject({ x: 0, y: 3, rows: 6 });
    expect(result.grid.cols).toBe(6);
    expect(grid.cursor).toMatchObject({ x: 5, y: 1, rows: 3 });
    expect(source).toHaveLength(4);
  });
  it("places the caret after an exact-width input, even if tmux trimmed trailing spaces", () => {
    const input = ["ABCD", "$", ""];
    const out = reflowGrid(input, { ...grid, cursor: { ...grid.cursor, x: 8 } }, 4);
    expect(out.lines).toEqual(["ABCD", "$", "", "", ""]);
    expect(out.grid.cursor).toMatchObject({ x: 0, y: 3, rows: 5 });
  });
  it("maps columns after wide cells pushed to the next row, including trailing empty cells", () => {
    const out = reflowGrid(["", "abc中", ""], { ...grid, cursor: { ...grid.cursor, x: 6 } }, 4);
    expect(out.grid.cursor).toMatchObject({ x: 3, y: 2, rows: 4 });
    expect(out.lines).toEqual(["", "abc", "中", ""]);
  });
  it("keeps an unwrapped grid intact and never invents visible rows for a hidden cursor", () => {
    const lines = ["a", "b", "c"];
    expect(reflowGrid(lines, grid, 80).lines).toBe(lines);
    const cursor = { ...grid.cursor, visible: false, x: 72 };
    expect(reflowGrid(lines, { ...grid, cursor }, 8).lines).toEqual(lines);
  });

  it("keeps a continuation's color on text and style updates, even across the scrollback boundary", async () => {
    const terminal = new Terminal({ cols: 4, rows: 3, allowProposedApi: true });
    let previous: string[] | null = null;
    async function paint(color: number, tail: string) {
      const frame = reflowGrid([`\x1b[${color}mABCD${tail}\x1b[0m`, "", ""], { ...grid, cursor: { ...grid.cursor, x: 0 } }, 4);
      const text = gridWrite(previous, frame.lines, terminal.rows, frame.grid.cursor);
      previous = frame.lines;
      await new Promise<void>((resolve) => terminal.write(text, resolve));
      const continuation = terminal.buffer.active.getLine(1)!;
      expect(continuation.translateToString(true)).toBe(tail);
      expect(continuation.getCell(0)?.getFgColor()).toBe(color - 30);
    }
    try {
      await paint(31, "1234");
      await paint(31, "1235");
      await paint(32, "1235");
      await paint(32, "12");
    } finally {
      terminal.dispose();
    }
  });
});
