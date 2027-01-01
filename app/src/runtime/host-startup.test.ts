import { expect, it, vi } from "vitest";
import { createStartupQueue, hostStartupOrder } from "./host-startup";

it("starts the last host first without reordering saved profiles", () => {
  const saved = ["a", "b", "c"].map(serverId => ({ serverId }));
  expect(hostStartupOrder(saved, "c").map(h => h.serverId)).toEqual(["c", "a", "b"]);
  expect(hostStartupOrder(saved, "other")).toBe(saved);
  expect(saved[0].serverId).toBe("a");
});

it("starts the fourth host promptly even when the first three probes hang", async () => {
  vi.useFakeTimers();
  try {
    const start = createStartupQueue();
    const attempts: number[] = [];
    const gate = new Promise<void>(resolve => setTimeout(resolve, 6000));
    for (let i = 0; i < 4; i++) void start(async () => { attempts.push(i); await gate; });
    expect(attempts).toEqual([0, 1, 2]);
    await vi.advanceTimersByTimeAsync(300);
    expect(attempts).toEqual([0, 1, 2, 3]);
    await vi.advanceTimersByTimeAsync(6000);
  } finally { vi.useRealTimers(); }
});
