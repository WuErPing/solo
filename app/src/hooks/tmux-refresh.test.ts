import { expect, it, vi } from "vitest";
import { PaneRefresh } from "./tmux-refresh";

it("uses a safety poll for streams, slows down on high RTT, then recovers", () => {
  const refresh = new PaneRefresh();
  expect(refresh.interval(150, true)).toBe(3000);
  expect(refresh.interval(150)).toBe(150);
  refresh.record(350);
  expect(refresh.interval(150)).toBe(700);
  for (let i = 0; i < 15; i++) refresh.record(20);
  expect(refresh.interval(150)).toBe(150);
});

it("coalesces activity during a read and prioritizes keyboard input over a delayed push", async () => {
  vi.useFakeTimers();
  try {
    const refresh = new PaneRefresh();
    refresh.record(300);
    const read = vi.fn(async () => undefined);
    const handlers = refresh.subscribe(read);
    handlers.push();
    handlers.push();
    handlers.push();
    expect(read).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(40);
    expect(read).toHaveBeenCalledTimes(1);
    handlers.input();
    expect(read).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(350);
    expect(read).toHaveBeenCalledTimes(2);
    handlers.push();
    handlers.input();
    handlers.dispose();
    await vi.advanceTimersByTimeAsync(1500);
    expect(read).toHaveBeenCalledTimes(3);
  } finally { vi.useRealTimers(); }
});
