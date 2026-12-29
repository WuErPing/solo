import { describe, expect, it, vi } from "vitest";
import { PreviewQueue, RenderCache, type RenderTask } from "./preview-render-queue";

const math = (tex: string): RenderTask => ({ kind: "math", tex, display: false });
const result = { widthPx: 10, heightPx: 20, xml: "<svg/>" };

describe("preview service", () => {
  it("coalesces requests, drops offscreen work and ignores stale replies", () => {
    const queue = new PreviewQueue(new RenderCache());
    const receive = vi.fn();
    const cancel = queue.subscribe(math("x"), receive);
    queue.subscribe(math("x"), receive);
    queue.subscribe(math("z"), receive)();
    cancel();
    const request = queue.take()!;
    expect(request.task).toEqual(math("x"));
    expect(queue.take()).toBeUndefined();
    queue.finish(request.id + 1, result);
    expect(receive).not.toHaveBeenCalled();
    queue.finish(request.id, result);
    expect(receive).toHaveBeenCalledTimes(1);
    expect(queue.take()).toBeUndefined();
    expect(queue.cached(math("x"))).toBe(result);
    expect(queue.cached({ kind: "math", tex: "x", display: true })).toBeUndefined();
  });

  it("fails a single item without poisoning the next or caching a crash", () => {
    const queue = new PreviewQueue(new RenderCache());
    const receive = vi.fn();
    queue.subscribe(math("a"), receive);
    queue.subscribe(math("b"), receive);
    queue.finish(queue.take()!.id, null);
    expect(receive).toHaveBeenCalledWith(null);
    expect(queue.cached(math("a"))).toBeUndefined();
    expect(queue.take()?.task).toEqual(math("b"));
  });

  it("evicts least recently used geometry and bounds retained string storage", () => {
    const cache = new RenderCache(2, 64);
    cache.set("x", result);
    cache.set("y", result);
    cache.get("x");
    cache.set("z", result);
    expect(cache.get("y")).toBeUndefined();
    expect(cache.get("x")).toBe(result);
    cache.set("huge", { ...result, xml: "a".repeat(200) });
    expect(cache.get("huge")).toBeUndefined();
    expect(cache.get("x")).toBe(result);
  });
});

it("restarts after a lost active job and retains the jobs behind it", () => {
  const queue = new PreviewQueue(new RenderCache());
  const first = vi.fn(), second = vi.fn();
  queue.subscribe(math("a"), first);
  queue.subscribe(math("b"), second);
  const stale = queue.take()!;
  expect(queue.workerLost()).toBe(true);
  expect(first).toHaveBeenCalledWith(null);
  expect(second).not.toHaveBeenCalled();
  const retry = queue.take()!;
  queue.finish(stale.id, result);
  expect(second).not.toHaveBeenCalled();
  queue.finish(retry.id, result);
  expect(second).toHaveBeenCalledWith(result);
});
