import { describe, it, expect } from "vitest";
import { nextRuns } from "./schedule-preview";
describe("automation preview", () => {
  const now = new Date("2026-12-25T01:00:00Z");
  it("uses the daemon's UTC clock and skips the current occurrence", () => {
    const runs = nextRuns(
      { type: "cron", expression: "0 1 * * 1-5", timezone: "Asia/Shanghai" },
      now,
    );
    expect(runs.map((d) => d.toISOString())).toEqual([
      "2026-12-28T01:00:00.000Z",
      "2026-12-29T01:00:00.000Z",
      "2026-12-30T01:00:00.000Z",
    ]);
  });
  it("respects interval, expiration and run count", () => {
    expect(nextRuns({ type: "every", everyMs: 60000 }, now, 2)).toHaveLength(2);
    expect(
      nextRuns({ type: "every", everyMs: 60000 }, now, 5, "2026-12-25T01:01:30Z"),
    ).toHaveLength(1);
    expect(nextRuns({ type: "cron", expression: "bad" }, now)).toEqual([]);
  });
});
