/**
 * @vitest-environment jsdom
 */
import React from "react";
import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useTasks, useUsageSchedule } from "./use-tasks";
import { refreshUsageSchedule } from "@/hooks/use-usage";
vi.mock("@/hooks/use-is-focused", () => ({ useIsFocused: () => page.focused }));
vi.mock("@/hooks/use-app-visible", () => ({ useAppVisible: () => page.visible }));

const { mockStore, page } = vi.hoisted(() => {
  const clients: Record<string, { scheduleList: ReturnType<typeof vi.fn> }> = {};
  const hostListListeners = new Set<() => void>();
  const serverListeners = new Map<string, Set<() => void>>();
  const state = {
    hosts: [] as { serverId: string; label: string; connectionStatus: string; clientGeneration?: number }[],
  };

  const store = {
    getHosts: vi.fn(() => state.hosts),
    subscribeHostList: vi.fn((listener: () => void) => {
      hostListListeners.add(listener);
      return () => {
        hostListListeners.delete(listener);
      };
    }),
    subscribe: vi.fn((serverId: string, listener: () => void) => {
      if (!serverListeners.has(serverId)) {
        serverListeners.set(serverId, new Set());
      }
      serverListeners.get(serverId)!.add(listener);
      return () => {
        serverListeners.get(serverId)?.delete(listener);
      };
    }),
    getSnapshot: vi.fn((serverId: string) => {
      const host = state.hosts.find((h) => h.serverId === serverId);
      if (!host) return null;
      return {
        connectionStatus: host.connectionStatus,
        clientGeneration: host.clientGeneration,
      };
    }),
    getClient: vi.fn((serverId: string) => {
      const c = clients[serverId];
      return c
        ? {
            ...c,
            on: page.listen,
            getLastServerInfoMessage: () => ({ capabilities: { ideas: true, tasks: page.supported, homeSummary: page.supported, homeEvents: page.events } }),
            loopTemplateList: async () => ({ templates: [] }),
            schedules: { ideas: page.supported ? page.overview : async () => ({ ideas: [] }) },
          }
        : null;
    }),
    _setHosts: (newHosts: typeof state.hosts) => {
      state.hosts = newHosts;
      hostListListeners.forEach((l) => l());
      state.hosts.forEach((host) => {
        serverListeners.get(host.serverId)?.forEach((l) => l());
      });
    },
    _setClients: (newClients: typeof clients) => {
      Object.keys(clients).forEach((k) => delete clients[k]);
      Object.assign(clients, newClients);
    },
  };

  return { mockStore: store, page: {
    focused: true, visible: true, supported: false, events: false, listen: vi.fn(), overview: vi.fn(async () => ({ tasks: [] })),
  } };
});

vi.mock("@/runtime/host-runtime", async () => {
  const actual = await vi.importActual<typeof import("react")>("react");
  return {
    getHostRuntimeStore: () => mockStore,
    useHostRuntimeSnapshot: (serverId: string) => ({
      ...mockStore.getSnapshot(serverId),
      client: {
        getLastServerInfoMessage: () => ({ capabilities: { tasks: true, taskControl: page.supported } }),
        schedules: { ideas: page.overview },
      },
    }),
    useHosts: () => {
      return actual.useSyncExternalStore(
        (callback) => mockStore.subscribeHostList(callback),
        () => mockStore.getHosts(),
        () => mockStore.getHosts(),
      );
    },
    isHostRuntimeConnected: (snapshot: { connectionStatus: string } | null) =>
      snapshot?.connectionStatus === "online",
  };
});

const saveTasks = vi.hoisted(() => vi.fn());
const saveHome = vi.hoisted(() => vi.fn());
vi.mock("@/stores/local-ideas", () => ({
  getIdeaLibrary: (id: string) => id === "alpha" ? { tasks: () => [], home: () => undefined, saveHome, saveTasks } : null,
}));

function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false },
    },
  });
}

function renderAggregatedHook(filter = "") {
  const queryClient = createQueryClient();
  const wrapper = ({ children }: { children: React.ReactNode }) =>
    React.createElement(QueryClientProvider, { client: queryClient }, children);
  return renderHook(() => useTasks(false, filter), { wrapper });
}

afterEach(() => {
  page.focused = page.visible = true;
  page.supported = page.events = false;
  page.listen.mockReset();
  page.overview.mockClear();
  mockStore._setHosts([]);
  mockStore._setClients({});
});

it("only requests scheduling for visible cards on capable, connected hosts", async () => {
  const host = { serverId: "mac", label: "Mac", connectionStatus: "online" };
  mockStore._setHosts([host]);
  const client = createQueryClient();
  const wrapper = ({ children }: { children: React.ReactNode }) =>
    React.createElement(QueryClientProvider, { client }, children);
  const { result, rerender, unmount } = renderHook((cards) => useUsageSchedule("mac", cards),
    { wrapper, initialProps: true });
  page.supported = true;
  rerender(false);
  page.focused = false;
  rerender(true);
  page.focused = true;
  page.visible = false;
  rerender(true);
  page.visible = true;
  mockStore._setHosts([{ ...host, connectionStatus: "offline" }]);
  rerender(true);
  expect(page.overview).not.toHaveBeenCalled();
  mockStore._setHosts([host]);
  rerender(true);
  await waitFor(() => expect(result.current?.tasks).toEqual([]));
  expect(page.overview).toHaveBeenCalledWith({ action: "overview" });
  refreshUsageSchedule(client, "another-host");
  expect(page.overview).toHaveBeenCalledOnce();
  refreshUsageSchedule(client, "mac");
  await waitFor(() => expect(page.overview).toHaveBeenCalledTimes(2));
  rerender(false);
  expect(result.current).toBeUndefined();
  refreshUsageSchedule(client, "mac");
  expect(page.overview).toHaveBeenCalledTimes(2);
  unmount();
  client.clear();
});

describe("useTasks", () => {
  it("watches capable hosts and refreshes just their Home summary after a change", async () => {
    page.supported = page.events = true;
    const off = vi.fn();
    let release!: () => void;
    page.overview.mockImplementationOnce(() => new Promise(resolve => {
      release = () => resolve({ tasks: [] });
    }));
    page.listen.mockReturnValue(off);
    mockStore._setClients({ alpha: { scheduleList: vi.fn() } });
    mockStore._setHosts([{ serverId: "alpha", label: "Mac", connectionStatus: "online" }]);
    const client = createQueryClient();
    const wrapper = ({ children }: { children: React.ReactNode }) =>
      React.createElement(QueryClientProvider, { client }, children);
    const { unmount } = renderHook(() => useTasks(true), { wrapper });
    await waitFor(() => expect(page.overview).toHaveBeenCalledWith({ action: "home", watchHome: true }));
    expect(page.listen.mock.calls[0][0]).toBe("tasks/home_changed");
    act(() => page.listen.mock.calls[0][1]());
    await waitFor(() => expect(page.overview).toHaveBeenCalledTimes(2));
    release();
    unmount();
    expect(off).toHaveBeenCalled();
    client.clear();
  });

  it("uses Home counts independently of the subset of tasks requiring attention", async () => {
    page.supported = true;
    const summary = { pendingCount: 9, tasks: [] };
    page.overview.mockResolvedValueOnce(summary);
    mockStore._setClients({ alpha: { scheduleList: vi.fn() } });
    mockStore._setHosts([{ serverId: "alpha", label: "Mac", connectionStatus: "online" }]);
    const client = createQueryClient();
    const wrapper = ({ children }: { children: React.ReactNode }) =>
      React.createElement(QueryClientProvider, { client }, children);
    const { result, unmount } = renderHook(() => useTasks(true), { wrapper });
    await waitFor(() => expect(result.current.count).toBe(9));
    expect(page.overview).toHaveBeenCalledWith({ action: "home" });
    expect(saveHome).toHaveBeenCalledWith(summary);
    expect(client.getQueryData(["tasks", "alpha", "overview", undefined])).toBeUndefined();
    unmount();
    client.clear();
  });

  it("only queries the host opened from a task or quota card", async () => {
    const unrelated = vi.fn(async () => ({ error: "Unrelated error" }));
    const selected = vi.fn(async () => ({ schedules: [] }));
    mockStore._setClients({ a: { scheduleList: unrelated }, b: { scheduleList: selected } });
    mockStore._setHosts(["a", "b"].map(serverId => ({ serverId, label: serverId, connectionStatus: "online" })));
    const { result } = renderAggregatedHook("b");
    await waitFor(() => expect(selected).toHaveBeenCalledOnce());
    expect(unrelated).not.toHaveBeenCalled();
    expect(result.current.issues).toEqual([]);
    expect(result.current.hosts).toHaveLength(2);
  });

  it("fetches immediately on a client switch and ignores the slower previous connection", async () => {
    const host = { serverId: "alpha", label: "Main", connectionStatus: "online" };
    const jobs = (id: string) => ({
      schedules: [{ id, name: id, status: "active", target: { type: "agent", agentId: "a" } }],
    });
    const slow = Promise.withResolvers<ReturnType<typeof jobs>>();
    const first = vi.fn(() => slow.promise);
    const next = vi.fn(async () => jobs("current"));
    mockStore._setClients({ alpha: { scheduleList: first } });
    mockStore._setHosts([{ ...host, clientGeneration: 1 }]);
    const { result } = renderAggregatedHook();
    await waitFor(() => expect(first).toHaveBeenCalledOnce());
    act(() => {
      mockStore._setClients({ alpha: { scheduleList: next } });
      mockStore._setHosts([{ ...host, clientGeneration: 2 }]);
    });
    await waitFor(() => expect(next).toHaveBeenCalledOnce());
    await act(async () => slow.resolve(jobs("stale")));
    await waitFor(() => expect(result.current.refreshing).toBe(false));
    expect(result.current.rows.map(row => row.id)).toEqual(["current"]);
    expect(saveTasks).toHaveBeenCalledOnce();
    expect(saveTasks).toHaveBeenCalledWith([expect.objectContaining({ id: "current" })]);
    expect(result.current.issues).toEqual([]);
  });

  it("aggregates schedules from all connected hosts", async () => {
    mockStore._setHosts([
      { serverId: "host-1", label: "Host One", connectionStatus: "online" },
      { serverId: "host-2", label: "Host Two", connectionStatus: "online" },
    ]);
    mockStore._setClients({
      "host-1": {
        scheduleList: vi.fn(async () => ({
          schedules: [
            {
              id: "s1",
              name: "Daily",
              prompt: "p1",
              cadence: { type: "cron", expression: "0 9 * * *" },
              target: { type: "agent", agentId: "a1" },
              cwd: null,
              status: "active",
              createdAt: "",
              updatedAt: "",
              nextRunAt: null,
              lastRunAt: null,
              pausedAt: null,
              expiresAt: null,
              maxRuns: null,
            },
          ],
          error: null,
        })),
      },
      "host-2": {
        scheduleList: vi.fn(async () => ({
          schedules: [
            {
              id: "s2",
              name: "Weekly",
              prompt: "p2",
              cadence: { type: "cron", expression: "0 10 * * 1" },
              target: { type: "agent", agentId: "a2" },
              cwd: null,
              status: "paused",
              createdAt: "",
              updatedAt: "",
              nextRunAt: null,
              lastRunAt: null,
              pausedAt: null,
              expiresAt: null,
              maxRuns: null,
            },
          ],
          error: null,
        })),
      },
    });

    const { result } = renderAggregatedHook();

    await waitFor(() => {
      expect(result.current.rows).toHaveLength(2);
    });

    expect(result.current.rows[0]).toMatchObject({
      id: "s1",
      serverId: "host-1",
      host: "Host One",
    });
    expect(result.current.rows[1]).toMatchObject({
      id: "s2",
      serverId: "host-2",
      host: "Host Two",
    });
    expect(result.current.count).toBe(1);
    expect(result.current.loading).toBe(false);
    expect(result.current.issues).toHaveLength(0);
  });

  it("ignores offline hosts", async () => {
    mockStore._setHosts([
      { serverId: "host-1", label: "Host One", connectionStatus: "online" },
      { serverId: "host-2", label: "Host Two", connectionStatus: "offline" },
    ]);
    mockStore._setClients({
      "host-1": {
        scheduleList: vi.fn(async () => ({
          schedules: [
            {
              id: "s1",
              name: "Daily",
              prompt: "p1",
              cadence: { type: "cron", expression: "0 9 * * *" },
              target: { type: "agent", agentId: "a1" },
              cwd: null,
              status: "active",
              createdAt: "",
              updatedAt: "",
              nextRunAt: null,
              lastRunAt: null,
              pausedAt: null,
              expiresAt: null,
              maxRuns: null,
            },
          ],
          error: null,
        })),
      },
    });

    const { result } = renderAggregatedHook();

    await waitFor(() => {
      expect(result.current.rows).toHaveLength(1);
    });

    expect(result.current.rows[0]?.serverId).toBe("host-1");
  });

  it("updates when a host comes online", async () => {
    mockStore._setHosts([{ serverId: "host-1", label: "Host One", connectionStatus: "offline" }]);
    mockStore._setClients({});

    const { result } = renderAggregatedHook();

    expect(result.current.rows).toHaveLength(0);

    mockStore._setClients({
      "host-1": {
        scheduleList: vi.fn(async () => ({
          schedules: [
            {
              id: "s1",
              name: "Daily",
              prompt: "p1",
              cadence: { type: "cron", expression: "0 9 * * *" },
              target: { type: "agent", agentId: "a1" },
              cwd: null,
              status: "active",
              createdAt: "",
              updatedAt: "",
              nextRunAt: null,
              lastRunAt: null,
              pausedAt: null,
              expiresAt: null,
              maxRuns: null,
            },
          ],
          error: null,
        })),
      },
    });
    mockStore._setHosts([{ serverId: "host-1", label: "Host One", connectionStatus: "online" }]);

    await waitFor(() => {
      expect(result.current.rows).toHaveLength(1);
    });
  });
});
