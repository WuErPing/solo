/**
 * @vitest-environment jsdom
 */
import React from "react";
import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { UsageQuotaSnapshot } from "@server/client/usage-rpc";
import { useUsage } from "./use-usage";
import { useAggregatedUsage } from "./use-aggregated-usage";

const { mockClient, runtime } = vi.hoisted(() => {
  const mockClient = {
    usageQuotaList: vi.fn(),
    getConnectionState: () => ({ status: "connected" }),
  };
  const runtime = {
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
  runtime.listeners.clear();
});

describe("Usage connection changes", () => {
  const previous = { snapshots: [makeUsageQuotaSnapshot()], cachedAt: "old" };
  const current = { snapshots: [makeUsageQuotaSnapshot()], cachedAt: "new" };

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

    expect(mockClient.usageQuotaList).toHaveBeenNthCalledWith(1, undefined);

    await act(async () => {
      result.current.refreshAll({ forceRefresh: true });
    });

    await waitFor(() => {
      expect(mockClient.usageQuotaList).toHaveBeenCalledTimes(2);
    });

    expect(mockClient.usageQuotaList).toHaveBeenNthCalledWith(2, { forceRefresh: true });
  });
});
