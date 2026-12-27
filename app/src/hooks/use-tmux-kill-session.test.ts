/** @vitest-environment jsdom */
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useTmuxKillSession } from "./use-tmux-kill-session";

const { getClient, resolveLivePane } = vi.hoisted(() => ({
  getClient: vi.fn(), resolveLivePane: vi.fn(),
}));
vi.mock("@/runtime/host-runtime", () => ({ getHostRuntimeStore: () => ({ getClient }) }));
vi.mock("./use-tmux-pane-input", () => ({ resolveLivePane }));
vi.mock("./use-app-visible", () => ({ useAppVisible: () => true }));

const target = { serverId: "host", sessionName: "dev", paneId: "%5", panePid: 11 };
const client = {
  getConnectionState: vi.fn(),
  subscribeConnectionStatus: vi.fn<((callback: (event: { status: string }) => void) => () => void)>(() => vi.fn()),
  tmuxKillSession: vi.fn().mockResolvedValue({}),
};

describe("tmux close", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getClient.mockReturnValue(client);
    client.getConnectionState.mockReturnValue({ status: "connected" });
  });

  it("never queues an offline preflight", async () => {
    client.getConnectionState.mockReturnValue({ status: "connecting" });
    const { result } = renderHook(() => useTmuxKillSession(true));
    await act(async () => { expect(await result.current.killSession(target)).toBe(false); });
    expect(resolveLivePane).not.toHaveBeenCalled();
    expect(client.tmuxKillSession).not.toHaveBeenCalled();
  });

  it.each(["blur", "replacement", "reconnect"])("cancels on %s during preflight", async (reason) => {
    const { result, rerender } = renderHook((active) => useTmuxKillSession(active), { initialProps: true });
    let disconnect = () => {};
    client.subscribeConnectionStatus.mockImplementationOnce((listener: (event: { status: string }) => void) => {
      disconnect = () => listener({ status: "disconnected" });
      return vi.fn();
    });
    const pending = Promise.withResolvers<void>();
    resolveLivePane.mockReturnValueOnce(pending.promise);
    let request!: Promise<boolean>;
    act(() => { request = result.current.killSession(target); });
    if (reason === "blur") rerender(false);
    if (reason === "replacement") getClient.mockReturnValue({ ...client });
    if (reason === "reconnect") disconnect();
    await act(async () => {
      pending.resolve();
      expect(await request).toBe(false);
    });
    expect(client.tmuxKillSession).not.toHaveBeenCalled();
  });

  it("dispatches once for a stable verified target despite double tap", async () => {
    const { result } = renderHook(() => useTmuxKillSession(true));
    await act(async () => {
      const close = result.current.killSession;
      expect(await Promise.all([close(target), close(target)])).toEqual([true, false]);
    });
    expect(client.tmuxKillSession).toHaveBeenCalledTimes(1);
    expect(client.tmuxKillSession).toHaveBeenCalledWith("dev");
  });
});
