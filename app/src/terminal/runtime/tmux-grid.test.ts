import { describe, expect, it } from "vitest";
import { gridLines, gridWrite, cursorRow, gridAnchor, isTap, type TmuxGrid } from "./tmux-grid";

const grid: TmuxGrid = {
  cursor: { x: 6, y: 1, rows: 3, visible: true, alternate: false, inMode: false, blocked: false, panePid: 123, program: "bash" },
  cols: 40, mode: "compose", editing: false, blocked: false,
};

describe("tmux grid", () => {
  it("maps physical rows including blanks and ignores scrollback for CUP", () => {
    const lines = gridLines("old\n123\nabc\n\n");
    expect(lines).toEqual(["old", "123", "abc", ""]);
    expect(cursorRow(4, grid.cursor, 3)).toBe(1);
    expect(cursorRow(4, grid.cursor, 8)).toBe(2);
    expect(gridWrite(lines, lines, 3, grid.cursor)).toBe("\x1b[?25l\x1b[2;7H");
    expect(gridWrite(lines, gridLines("old\n123\nnew\n\n"), 3, grid.cursor)).toContain("\x1b[2;1H");
    expect(gridWrite(lines, gridLines("new\n123\nabc\n\n"), 3, grid.cursor)).toContain("\x1b[3J");
  });
  it("appends or rolls long captures without clearing the screen or resending history", () => {
    for (const length of [200, 1000, 5000]) {
      const before = Array.from({ length }, (_, n) => n + "a".repeat(86));
      for (const drop of [0, 1, 3]) {
        const next = [...before.slice(drop), "tail", "another", "end"];
        const out = gridWrite(before, next, 32, grid.cursor);
        expect(out).not.toContain("\x1b[3J");
        expect(out).toContain("\r\ntail\r\nanother\r\nend");
        expect(out.length).toBeLessThan(1024);
      }
    }
  });

  it("fully restores a changed history or a shifted style boundary", () => {
    const before = ["\x1b[31mred", "b", "c", "d", "e", "f", "g"];
    expect(gridWrite(before, [...before.slice(1), "next"], 3, grid.cursor)).toContain("\x1b[3J");
    expect(gridWrite(before, ["b", "c", "d", "different", "f", "g", "next"], 3, grid.cursor)).toContain("\x1b[3J");
  });

  it("accounts for scale and horizontal pan and hides stale positions", () => {
    const box = { left: 0, top: 0, width: 200, height: 100 };
    expect(gridAnchor(grid, 1, 5, { ...box, left: -20 }, box)).toEqual({ x: 10, y: 20, height: 20 });
    expect(gridAnchor(grid, 1, 5, { ...box, left: -60 }, box)).toBeNull();
    expect(gridAnchor(grid, -1, 5, box, box)).toBeNull();
    expect(gridAnchor({ ...grid, cursor: { ...grid.cursor, visible: false } }, 1, 5, box, box)).toBeNull();
  });
  it("rejects swipes and long press", () => {
    expect(isTap(2, 2, 150)).toBe(true);
    expect(isTap(8, 0, 120)).toBe(false);
    expect(isTap(0, 9, 120)).toBe(false);
    expect(isTap(0, 0, 500)).toBe(false);
  });
});
