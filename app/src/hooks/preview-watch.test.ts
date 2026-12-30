import { expect, it, vi } from "vitest";
import type { DaemonClient } from "@server/client/daemon-client";
import { PreviewWatch } from "./preview-watch";

it("buffers invalidations received before the last chunk and releases a superseded watch", () => {
  vi.useFakeTimers();
  try {
    const stop = vi.fn().mockResolvedValue({});
    const unsubscribe = vi.fn();
    const on = vi.fn(() => unsubscribe);
    const client = { on, isConnected:true, workspaces:{previewPage:stop} } as unknown as DaemonClient;
    const watcher = new PreviewWatch(client, "/project");
    const refresh = vi.fn();
    const first = watcher.start("one", refresh);
    const listener = (on.mock.calls[0] as unknown as [string,(e: unknown) => void])[1];
    listener({payload:{requestId:"preview-change:one",preview:{changed:true}}});
    vi.advanceTimersByTime(1000);
    expect(refresh).not.toHaveBeenCalled();
    first.accept();
    vi.advanceTimersByTime(200);
    expect(refresh).toHaveBeenCalledTimes(1);
    watcher.start("two",refresh).accept();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    watcher.stop();
    expect(stop).toHaveBeenCalledWith(expect.objectContaining({stopWatch:"two"}));
  } finally { vi.useRealTimers(); }
});
