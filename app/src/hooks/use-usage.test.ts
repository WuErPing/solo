/**
 * @vitest-environment jsdom
 */
import React from "react";
import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { UsageQuotaSnapshot } from "@server/client/usage-rpc";
import type { UsageQuotaListOptions } from "@server/client/daemon-client";
import { useUsage, useUsageEvents } from "./use-usage";
import { useAggregatedUsage } from "./use-aggregated-usage";

const { mockClient, runtime } = vi.hoisted(() => {
  const events = new Set<() => void>();
  const mockClient = {
    on: (event: string, fn: () => void) => {
      if (event === "usage/quota/changed") events.add(fn);
      return () => events.delete(fn);
    },
    getLastServerInfoMessage: () => ({ capabilities: { usageProviderRefresh: true } }),
    usageQuotaList: vi.fn(),
    getConnectionState: () => ({ status: "connected" }),
  };
  const runtime = {
    events,
    visible: true,
    client: mockClient,
    online: true,
    recoveryPhase: undefined as string | undefined,
    generation: 1,
    hosts: [{ serverId: "server-1", label: "Local" }],
    listeners: new Set<() => void>(),
    subscribe: (_id: string, notify: () => void) => {
      runtime.listeners.add(notify);
      return () => runtime.listeners.delete(notify);
    },
    getClient: () => runtime.client,
    getSnapshot: () => ({
      connectionStatus: runtime.online ? "online" : "offline",
      client: runtime.client,
      recoveryPhase: runtime.recoveryPhase,
      clientGeneration: runtime.generation,
    }),
  };
  return { mockClient, runtime };
});

vi.mock("@/hooks/use-app-visible", () => ({ useAppVisible: () => runtime.visible }));

vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: () => runtime.client,
  useHostRuntimeIsConnected: () => runtime.online,
  getHostRuntimeStore: () => runtime,
  useHosts: () => runtime.hosts,
  isHostRuntimeConnected: () => runtime.online,
}));

function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false },
    },
  });
}

function renderUsageHook(options?: { serverId?: string; enabled?: boolean }) {
  const queryClient = createQueryClient();
  const wrapper = ({ children }: { children: React.ReactNode }) =>
    React.createElement(QueryClientProvider, { client: queryClient }, children);

  return renderHook(
    () => useUsage({ serverId: options?.serverId ?? "server-1", enabled: options?.enabled }),
    { wrapper },
  );
}

function makeUsageQuotaSnapshot(overrides: Partial<UsageQuotaSnapshot> = {}): UsageQuotaSnapshot {
  return {
    provider: "anthropic",
    plan: { name: "Pro", tier: "pro" },
    quotas: [
      {
        name: "5h",
        label: "5h",
        used: 10,
        limit: 100,
        usedPct: 10,
        unit: "requests",
        windowStart: null,
        resetAt: null,
        resetIn: "2h 30m",
      },
    ],
    fetchedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

afterEach(() => {
  mockClient.usageQuotaList.mockReset();
  runtime.client = mockClient;
  runtime.online = true;
  runtime.generation = 1;
  runtime.visible = true;
  runtime.events.clear();
  vi.useRealTimers();
  runtime.listeners.clear();
});

describe("Usage connection changes", () => {
  const previous = { snapshots: [makeUsageQuotaSnapshot()], cachedAt: "old" };
  const current = { snapshots: [makeUsageQuotaSnapshot()], cachedAt: "new" };

  it("retains a targeted refresh when a slower full read finishes", async () => {
    const fresh = makeUsageQuotaSnapshot({ fetchedAt: "2026-01-01T00:02:00.000Z" });
    const second = makeUsageQuotaSnapshot({ provider: "second" });
    let finish!: () => void;
    mockClient.usageQuotaList.mockResolvedValueOnce(previous)
      .mockImplementationOnce(() => new Promise(resolve => {
        finish = () => resolve({ snapshots: [...previous.snapshots, second] });
      })).mockResolvedValueOnce({ snapshots: [fresh] });
    const { result } = renderUsageHook();
    await waitFor(() => expect(result.current.snapshots).toHaveLength(1));
    act(() => result.current.refreshAll());
    await waitFor(() => expect(finish).toBeDefined());
    await act(async () => result.current.refreshProvider!("anthropic"));
    expect(mockClient.usageQuotaList).toHaveBeenLastCalledWith({ provider: "anthropic", forceRefresh: true });
    act(() => finish());
    await waitFor(() => expect(result.current.snapshots).toHaveLength(2));
    expect(result.current.snapshots).toContainEqual(fresh);
  });

  it("uses the later single-provider request even when a full read resolves first", async () => {
    const middle = makeUsageQuotaSnapshot({ fetchedAt: "2026-01-01T00:01:00.000Z" });
    const latest = makeUsageQuotaSnapshot({ fetchedAt: "2026-01-01T00:02:00.000Z" });
    let full!: () => void;
    let card!: () => void;
    mockClient.usageQuotaList.mockResolvedValueOnce(previous)
      .mockImplementationOnce(() => new Promise(resolve => {
        full = () => resolve({ snapshots: [middle] });
      })).mockImplementationOnce(() => new Promise(resolve => {
        card = () => resolve({ snapshots: [latest] });
      }));
    const { result } = renderUsageHook();
    await waitFor(() => expect(result.current.snapshots).toHaveLength(1));
    act(() => result.current.refreshAll());
    await waitFor(() => expect(full).toBeDefined());
    const single = result.current.refreshProvider!("anthropic");
    act(() => full());
    await waitFor(() => expect(result.current.snapshots).toEqual([middle]));
    await act(async () => { card(); await single; });
    await waitFor(() => expect(result.current.snapshots).toEqual([latest]));
  });

  it("preserves a coalesced change when another host reconnects", async () => {
    vi.useFakeTimers();
    const cache = createQueryClient();
    const invalidate = vi.spyOn(cache, "invalidateQueries");
    const wrapper = ({ children }: { children: React.ReactNode }) =>
      React.createElement(QueryClientProvider, { client: cache }, children);
    const { rerender, unmount } = renderHook((hosts: {serverId: string}[]) => useUsageEvents(hosts, true), {
      wrapper, initialProps: [{ serverId: "a" }],
    });
    act(() => runtime.events.forEach(f => { f(); f(); }));
    rerender([{ serverId: "a" }, { serverId: "b" }]);
    await act(async () => vi.advanceTimersByTimeAsync(125));
    expect(invalidate).toHaveBeenCalledExactlyOnceWith({ queryKey: ["usage", "a"] });
    unmount();
    cache.clear();
  });

  function renderDashboard(queryClient = createQueryClient()) {
    return renderHook(
      () => {
        const usage = useAggregatedUsage();
        const { refreshAll } = usage;
        React.useEffect(() => refreshAll(), [refreshAll]);
        return usage;
      },
      {
        wrapper: ({ children }) =>
          React.createElement(QueryClientProvider, { client: queryClient }, children),
      },
    );
  }

  it("resolves the latest client again when React Query retries after a connection gap", async () => {
    const replacement = vi.fn().mockResolvedValue(current);
    mockClient.usageQuotaList.mockRejectedValue(new Error("Daemon client closed"));
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: {
          retryDelay: () => {
            runtime.client = { ...mockClient, usageQuotaList: replacement };
            return 10;
          },
        },
      },
    });
    const { result } = renderDashboard(queryClient);
    await waitFor(() => expect(result.current.groups[0]?.cachedAt).toBe("new"));
    expect(result.current.error).toBeNull();
    expect(mockClient.usageQuotaList).toHaveBeenCalledTimes(1);
    expect(replacement).toHaveBeenCalledTimes(1);
  });

  it("keeps cached usage during a disconnect, drops the obsolete error and reloads on reconnect", async () => {
    mockClient.usageQuotaList
      .mockResolvedValueOnce(previous)
      .mockRejectedValue(new Error("Daemon client closed"));
    const { result } = renderDashboard();
    await waitFor(() => expect(result.current.groups[0]?.cachedAt).toBe("old"));
    act(() => result.current.refreshAll({ forceRefresh: true }));
    await waitFor(() => expect(result.current.error).not.toBeNull());
    act(() => {
      runtime.online = false;
      runtime.recoveryPhase = "silent";
      runtime.listeners.forEach((notify) => notify());
    });
    expect(result.current.error).toBeNull();
    expect(result.current.groups[0]?.cachedAt).toBe("old");
    expect(result.current.groups[0]?.serverLabel).toBe("Local");
    act(() => {
      runtime.recoveryPhase = "reconnecting";
      runtime.listeners.forEach((notify) => notify());
    });
    expect(result.current.groups[0]?.serverLabel).toBe("Local · Reconnecting…");
    act(() => {
      runtime.recoveryPhase = undefined;
      runtime.listeners.forEach((notify) => notify());
    });
    expect(result.current.groups[0]?.serverLabel).toBe("Local · Offline");
    const replacement = vi.fn().mockResolvedValue(current);
    act(() => {
      runtime.online = true;
      runtime.client = { ...mockClient, usageQuotaList: replacement };
      runtime.generation++;
      runtime.listeners.forEach((notify) => notify());
    });
    await waitFor(() => expect(result.current.groups[0]?.cachedAt).toBe("new"));
    expect(replacement).toHaveBeenCalledTimes(1);
    expect(result.current.error).toBeNull();
  });

  it("does not replay a cancelled read after the new client has already refreshed", async () => {
    let rejectRead!: (error: Error) => void;
    const pending = new Promise((_, reject) => {
      rejectRead = reject;
    });
    mockClient.usageQuotaList.mockResolvedValueOnce(previous).mockReturnValueOnce(pending);
    const { result } = renderDashboard();
    await waitFor(() => expect(result.current.groups[0]?.cachedAt).toBe("old"));
    act(() => result.current.refreshAll({ forceRefresh: true }));
    const replacement = vi.fn().mockResolvedValue(current);
    act(() => {
      runtime.client = { ...mockClient, usageQuotaList: replacement };
      runtime.generation++;
      runtime.listeners.forEach((notify) => notify());
    });
    act(() => result.current.refreshAll({ forceRefresh: true }));
    await waitFor(() => expect(result.current.groups[0]?.cachedAt).toBe("new"));
    await act(async () => rejectRead(new Error("Daemon client closed")));
    expect(replacement).toHaveBeenCalledTimes(1);
    expect(result.current.error).toBeNull();
  });

  it("refreshes the same host through the replacement client without changing the host list", async () => {
    mockClient.usageQuotaList
      .mockResolvedValueOnce(previous)
      .mockRejectedValue(new Error("Transport not connected (status: disposed)"));
    const queryClient = createQueryClient();
    const { result } = renderHook(() => useAggregatedUsage(), {
      wrapper: ({ children }) =>
        React.createElement(QueryClientProvider, { client: queryClient }, children),
    });
    await waitFor(() => expect(result.current.groups[0]?.cachedAt).toBe("old"));
    const replacement = vi.fn().mockResolvedValue(current);
    const refresh = result.current.refreshAll;
    act(() => {
      runtime.client = { ...mockClient, usageQuotaList: replacement };
      runtime.generation++;
      runtime.listeners.forEach((notify) => notify());
      refresh({ forceRefresh: true });
    });
    await waitFor(() => expect(result.current.groups[0]?.cachedAt).toBe("new"));
    expect(result.current.error).toBeNull();
    expect(mockClient.usageQuotaList).toHaveBeenCalledTimes(1);
    expect(replacement).toHaveBeenCalledWith({ forceRefresh: true });
    expect(result.current.refreshAll).not.toBe(refresh);
  });

  it("ignores successful replies from the replaced connection", async () => {
    const replacement = vi.fn().mockResolvedValue(current);
    mockClient.usageQuotaList.mockImplementationOnce(async () => {
      runtime.client = { ...mockClient, usageQuotaList: replacement };
      runtime.generation++;
      return previous;
    });
    const { result } = renderUsageHook();
    await waitFor(() => expect(result.current.cachedAt).toBe("new"));
    expect(replacement).toHaveBeenCalledTimes(1);
  });

  it("refreshes on completion even during the initial dashboard read", async () => {
    let finish!: (value: typeof previous) => void;
    mockClient.usageQuotaList.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }))
      .mockResolvedValue(current);
    const { result } = renderDashboard();
    act(() => runtime.events.forEach((notify) => notify()));
    await act(async () => finish(previous));
    await waitFor(() => expect(result.current.groups[0]?.cachedAt).toBe("new"));
  });

  it("retries an interrupted read once on the new client and keeps the force flag", async () => {
    const replacement = vi.fn().mockResolvedValue(current);
    mockClient.usageQuotaList.mockResolvedValueOnce(previous).mockImplementationOnce(async () => {
      runtime.client = { ...mockClient, usageQuotaList: replacement };
      throw new Error("Daemon client closed");
    });
    const { result } = renderUsageHook();
    await waitFor(() => expect(result.current.cachedAt).toBe("old"));
    act(() => result.current.refreshAll({ forceRefresh: true }));
    await waitFor(() => expect(result.current.cachedAt).toBe("new"));
    expect(result.current.error).toBeNull();
    expect(replacement).toHaveBeenCalledExactlyOnceWith({ forceRefresh: true });
  });
});

describe("useUsage", () => {
  it("loads usage snapshots from the daemon client", async () => {
    const snapshots: UsageQuotaSnapshot[] = [
      makeUsageQuotaSnapshot({ provider: "anthropic" }),
      makeUsageQuotaSnapshot({ provider: "openai", plan: null }),
    ];

    mockClient.usageQuotaList.mockResolvedValueOnce({
      requestId: "req-1",
      snapshots,
      cachedAt: "2026-01-01T00:00:00.000Z",
      error: null,
    });

    const { result } = renderUsageHook();

    await waitFor(() => {
      expect(mockClient.usageQuotaList).toHaveBeenCalledTimes(1);
    });

    await waitFor(() => {
      expect(result.current.snapshots).toHaveLength(2);
    });

    expect(result.current.snapshots[0]!.provider).toBe("anthropic");
    expect(result.current.snapshots[1]!.plan).toBeNull();
    expect(result.current.cachedAt).toBe("2026-01-01T00:00:00.000Z");
    expect(result.current.isInitialLoad).toBe(false);
    expect(result.current.error).toBeNull();
  });

  it("returns empty array when no snapshots exist", async () => {
    mockClient.usageQuotaList.mockResolvedValueOnce({
      requestId: "req-1",
      snapshots: [],
      cachedAt: "2026-01-01T00:00:00.000Z",
      error: null,
    });

    const { result } = renderUsageHook();

    await waitFor(() => {
      expect(result.current.isInitialLoad).toBe(false);
    });

    expect(result.current.snapshots).toEqual([]);
    expect(result.current.error).toBeNull();
  });

  it("does not call usageQuotaList when disabled", async () => {
    const { result } = renderUsageHook({ enabled: false });

    await act(async () => {
      await Promise.resolve();
    });

    expect(mockClient.usageQuotaList).not.toHaveBeenCalled();
    expect(result.current.snapshots).toEqual([]);
    expect(result.current.isInitialLoad).toBe(false);
  });

  it("does not call usageQuotaList when serverId is empty", async () => {
    const { result } = renderUsageHook({ serverId: "" });

    await act(async () => {
      await Promise.resolve();
    });

    expect(mockClient.usageQuotaList).not.toHaveBeenCalled();
    expect(result.current.snapshots).toEqual([]);
  });

  it("surfaces error when usageQuotaList fails", async () => {
    mockClient.usageQuotaList.mockResolvedValueOnce({
      requestId: "req-1",
      snapshots: [],
      cachedAt: "2026-01-01T00:00:00.000Z",
      error: "connection lost",
    });

    const { result } = renderUsageHook();

    await waitFor(() => {
      expect(result.current.error).toBe("connection lost");
    });

    expect(result.current.snapshots).toEqual([]);
    expect(result.current.isInitialLoad).toBe(false);
  });

  it("surfaces per-provider errors", async () => {
    mockClient.usageQuotaList.mockResolvedValueOnce({
      requestId: "req-1",
      snapshots: [makeUsageQuotaSnapshot()],
      errors: { openai: "rate limited" },
      cachedAt: "2026-01-01T00:00:00.000Z",
      error: null,
    });

    const { result } = renderUsageHook();

    await waitFor(() => {
      expect(result.current.snapshots).toHaveLength(1);
    });

    expect(result.current.errors).toEqual({ openai: "rate limited" });
    expect(result.current.error).toBeNull();
  });

  it("refreshes usage when refreshAll is called", async () => {
    mockClient.usageQuotaList
      .mockResolvedValueOnce({
        requestId: "req-1",
        snapshots: [makeUsageQuotaSnapshot()],
        cachedAt: "2026-01-01T00:00:00.000Z",
        error: null,
      })
      .mockResolvedValueOnce({
        requestId: "req-2",
        snapshots: [makeUsageQuotaSnapshot(), makeUsageQuotaSnapshot({ provider: "openai" })],
        cachedAt: "2026-01-01T00:01:00.000Z",
        error: null,
      });

    const { result } = renderUsageHook();

    await waitFor(() => {
      expect(result.current.snapshots).toHaveLength(1);
    });

    await act(async () => {
      result.current.refreshAll();
    });

    await waitFor(() => {
      expect(result.current.snapshots).toHaveLength(2);
    });

    expect(mockClient.usageQuotaList).toHaveBeenCalledTimes(2);
  });

  it("passes forceRefresh to the daemon client when requested", async () => {
    mockClient.usageQuotaList.mockResolvedValue({
      requestId: "req-1",
      snapshots: [makeUsageQuotaSnapshot()],
      cachedAt: "2026-01-01T00:00:00.000Z",
      error: null,
    });

    const { result } = renderUsageHook();

    await waitFor(() => {
      expect(result.current.snapshots).toHaveLength(1);
    });

    expect(mockClient.usageQuotaList).toHaveBeenNthCalledWith(1, { onPartial: expect.any(Function) });

    await act(async () => {
      result.current.refreshAll({ forceRefresh: true });
    });

    await waitFor(() => {
      expect(mockClient.usageQuotaList).toHaveBeenCalledTimes(2);
    });

    expect(mockClient.usageQuotaList).toHaveBeenNthCalledWith(2, { forceRefresh: true });
  });
});

describe.each(["single", "all"])("Usage refresh for %s", (kind) => {
  function mount(queryClient = createQueryClient()) {
    const wrapper = ({ children }: { children: React.ReactNode }) =>
      React.createElement(QueryClientProvider, { client: queryClient }, children);
    return kind === "single"
      ? renderHook(() => useUsage({ serverId: "server-1" }), { wrapper })
      : renderHook(() => useAggregatedUsage(), { wrapper });
  }

  const early = {
    requestId: "first", partial: true, cachedAt: "preview", error: null,
    snapshots: [makeUsageQuotaSnapshot({ provider: "codex" })],
  };
  const complete = {
    ...early, partial: false, cachedAt: "complete", errors: { kimi: "offline" },
  };
  function reading(hook: ReturnType<typeof mount>) {
    const usage = hook.result.current;
    return "groups" in usage ? usage.groups[0] : usage;
  }

  it("shows a ready provider during the first read and keeps the complete list during refresh", async () => {
    const first = Promise.withResolvers<typeof complete>();
    const next = Promise.withResolvers<typeof complete>();
    mockClient.usageQuotaList.mockReturnValueOnce(first.promise).mockReturnValueOnce(next.promise);
    const hook = mount();
    const options: UsageQuotaListOptions = mockClient.usageQuotaList.mock.calls[0]![0];
    act(() => options.onPartial!(early));
    await waitFor(() => expect(reading(hook)?.cachedAt).toBe("preview"));
    expect(hook.result.current.isInitialLoad).toBe(false);
    expect(hook.result.current.isRevalidating).toBe(true);
    await act(async () => first.resolve(complete));
    await waitFor(() => expect(reading(hook)?.errors).toEqual({ kimi: "offline" }));
    expect(hook.result.current.isRevalidating).toBe(false);
    act(() => hook.result.current.refreshAll({ forceRefresh: true }));
    expect(reading(hook)?.errors).toEqual({ kimi: "offline" });
    expect(mockClient.usageQuotaList).toHaveBeenLastCalledWith({ forceRefresh: true });
    await act(async () => next.resolve(complete));
    hook.unmount();
  });

  it("ignores late previews and completes an interrupted list on return", async () => {
    const cache = createQueryClient();
    cache.setDefaultOptions({ queries: { refetchOnMount: false, retry: false } });
    const first = Promise.withResolvers<typeof complete>();
    mockClient.usageQuotaList.mockReturnValueOnce(first.promise).mockResolvedValue(complete);
    const hook = mount(cache);
    const options: UsageQuotaListOptions = mockClient.usageQuotaList.mock.calls[0]![0];
    act(() => options.onPartial!(early));
    await waitFor(() => expect(reading(hook)?.cachedAt).toBe("preview"));
    hook.unmount();
    options.onPartial!({ ...early, cachedAt: "cancelled" });
    expect(cache.getQueryData(["usage", "server-1"])).toMatchObject({ cachedAt: "preview" });
    const resumed = mount(cache);
    await waitFor(() => expect(reading(resumed)?.cachedAt).toBe("complete"));
    await act(async () => first.resolve({ ...complete, cachedAt: "late" }));
    expect(reading(resumed)?.cachedAt).toBe("complete");
    resumed.unmount();
  });

  it("rejects previews received after the transport changes", async () => {
    const cache = createQueryClient();
    const first = Promise.withResolvers<typeof complete>();
    mockClient.usageQuotaList.mockReturnValueOnce(first.promise).mockResolvedValue(complete);
    const hook = mount(cache);
    const options: UsageQuotaListOptions = mockClient.usageQuotaList.mock.calls[0]![0];
    runtime.generation++;
    options.onPartial!(early);
    expect(cache.getQueryData(["usage", "server-1"])).toBeUndefined();
    await act(async () => first.resolve(complete));
    await waitFor(() => expect(reading(hook)?.cachedAt).toBe("complete"));
    expect(mockClient.usageQuotaList).toHaveBeenCalledTimes(2);
    hook.unmount();
  });

  it("refetches after a release, stops offscreen and reconnects without waiting for staleTime", async () => {
    mockClient.usageQuotaList.mockResolvedValue({ snapshots: [], cachedAt: "now" });
    const hook = mount();
    await waitFor(() => expect(runtime.events.size).toBe(1));
    expect(mockClient.usageQuotaList).toHaveBeenCalledTimes(1);
    await act(async () => runtime.events.forEach((notify) => notify()));
    await waitFor(() => expect(mockClient.usageQuotaList).toHaveBeenCalledTimes(2));
    runtime.visible = false;
    hook.rerender();
    expect(runtime.events.size).toBe(0);
    runtime.visible = true;
    hook.rerender();
    await waitFor(() => expect(mockClient.usageQuotaList).toHaveBeenCalledTimes(3));
    act(() => {
      runtime.online = false;
      runtime.listeners.forEach((notify) => notify());
    });
    hook.rerender();
    expect(runtime.events.size).toBe(0);
    act(() => {
      runtime.online = true;
      runtime.listeners.forEach((notify) => notify());
    });
    hook.rerender();
    await waitFor(() => expect(mockClient.usageQuotaList).toHaveBeenCalledTimes(4));
    hook.unmount();
    expect(runtime.events.size).toBe(0);
  });

  it("wakes at a reset, then once per minute without looping on old timestamps", async () => {
    vi.useFakeTimers();
    const snapshot = makeUsageQuotaSnapshot();
    snapshot.quotas[0]!.resetAt = new Date(Date.now() + 12_000).toISOString();
    mockClient.usageQuotaList.mockResolvedValue({ snapshots: [snapshot], cachedAt: "now" });
    const hook = mount();
    const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
    await advance(11_000);
    expect(mockClient.usageQuotaList).toHaveBeenCalledTimes(1);
    await advance(3_000);
    expect(mockClient.usageQuotaList).toHaveBeenCalledTimes(2);
    await advance(60_000);
    expect(mockClient.usageQuotaList).toHaveBeenCalledTimes(3);
    runtime.visible = false;
    hook.rerender();
    await advance(120_000);
    expect(mockClient.usageQuotaList).toHaveBeenCalledTimes(3);
    hook.unmount();
  });
});
