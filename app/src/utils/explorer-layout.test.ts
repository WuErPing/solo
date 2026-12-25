import { describe, expect, it } from "vitest";
import { explorerLayout } from "./explorer-layout";
describe("explorer width budget", () => {
  it("keeps at least 520px of content and overlays on small screens", () => {
    expect(explorerLayout(768, 320, 400).overlay).toBe(true);
    expect(explorerLayout(1024, 320, 400).overlay).toBe(true);
    expect(explorerLayout(1024, 0, 400)).toMatchObject({ width: 400, overlay: false });
    expect(explorerLayout(1200, 320, 400)).toMatchObject({ width: 360, overlay: false });
    expect(explorerLayout(1440, 320, 400)).toMatchObject({ width: 400, overlay: false });
  });
});
