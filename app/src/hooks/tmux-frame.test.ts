import { expect, it } from "vitest";
import { applyPaneDelta } from "./tmux-frame";

it("applies only the expected base, preserving ANSI, blank lines and history", () => {
  const previous = { content: "drop\n你\nold\n\n", contentHash: "a" };
  const patch = { base: "a", drop: 1, keep: 1, rows: ["\x1b[32mnew"], tail: 2 };
  expect(applyPaneDelta(previous, patch)).toBe("你\n\x1b[32mnew\n\n");
  expect(applyPaneDelta(previous, { ...patch, base: "other" })).toBeNull();
  expect(applyPaneDelta(previous, { ...patch, keep: 5 })).toBeNull();
  expect(applyPaneDelta(undefined, patch)).toBeNull();
});
