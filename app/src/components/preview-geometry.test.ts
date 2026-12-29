import { expect, it } from "vitest";
import { boundedScale } from "./preview-geometry";

it("limits physical SVG bitmap allocations on high density screens", () => {
  expect(boundedScale(100, 20, 3)).toBe(1);
  for (const [width, height] of [[4096,4096],[32768,30],[1,32768],[800,1400]]) {
    const physical = boundedScale(width, height, 3) * 3;
    expect(width * height * physical * physical).toBeLessThanOrEqual(3000001);
    expect(Math.max(width,height) * physical).toBeLessThanOrEqual(3072);
  }
});
