import { describe, expect, it } from "vitest";
import { moveAnchor, restoreOffset, shouldFollowGrowth } from "./tmux-scroll-restore";

describe("tmux reading position", () => {
  it("keeps following when a delayed web scroll event sees the next batch of measured rows", () => {
    const view = { following: true, contentHeight: 820, offset: 225 };
    expect(shouldFollowGrowth(view, 225, 4480, false)).toBe(true);
    expect(shouldFollowGrowth(view, 125, 4480, false)).toBe(false);
    expect(shouldFollowGrowth(view, 225, 820, false)).toBe(false);
    expect(shouldFollowGrowth(view, 225, 4480, true)).toBe(false);
    expect(shouldFollowGrowth({ ...view, following: false }, 225, 4480, false)).toBe(false);
  });

  it("waits for enough measured rows instead of clipping to the first batch", () => {
    const saved = { offset: 3000, lines: 400, fromEnd: true };
    expect(restoreOffset(saved, 320, true, false)).toBeNull();
    expect(restoreOffset(saved, 3480, true, false)).toBe(3000);
    expect(restoreOffset(saved, 320, true, true)).toBe(320);
  });

  it("converts legacy Android offsets only after measuring the true end", () => {
    const saved = { offset: 150, lines: 400 };
    expect(restoreOffset(saved, 320, true, false)).toBeNull();
    expect(restoreOffset(saved, 3480, true, true)).toBe(3330);
    expect(restoreOffset(saved, 320, false, false)).toBe(150);
  });
});

describe("pagination anchor", () => {
  it("tracks the reader during a slow request, then stops adjusting on user scroll", () => {
    const anchor = { depth: 200, offset: 0, height: 4500 };
    const moved = moveAnchor(anchor, true, 0, 1000, false);
    expect(moved).toEqual({ ...anchor, offset: 1000 });
    expect(moveAnchor(moved, false, 1990, 1990, false)).toBe(moved);
    expect(moveAnchor(moved, false, 1990, 1900, false)).toBeNull();
    expect(moveAnchor(moved, false, 1990, 1990, true)).toBeNull();
  });
});
