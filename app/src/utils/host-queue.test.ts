import { expect, it, vi } from "vitest";
import { createHostQueue } from "./host-queue";

it("bounds host reads, drops cancelled queued work and keeps a slot for an active request", async () => {
  const read = createHostQueue(1);
  let finish!: () => void;
  const first = read(undefined, () => new Promise<void>(resolve => { finish = resolve; }));
  const gone = new AbortController();
  const stale = vi.fn(async () => 1);
  const cancelled = read(gone.signal, stale);
  const last = vi.fn(async () => 2);
  const next = read(undefined, last);
  gone.abort();
  await expect(cancelled).rejects.toThrow();
  expect(last).not.toHaveBeenCalled();
  finish();
  await first;
  await expect(next).resolves.toBe(2);
  expect(stale).not.toHaveBeenCalled();
});
