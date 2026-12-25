/**
 * @vitest-environment jsdom
 */
import React from "react";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { computeTmuxAgentsRefetchInterval, useAggregatedTmuxAgents } from "./use-tmux-agents";

const { mockStore, mockClient, mockHosts } = vi.hoisted(() => {
  const store = {
    getClient: vi.fn(),
    getSnapshot: vi.fn(),
  };
  const client = {
    tmuxListAgents: vi.fn(),
    getConnectionState: vi.fn(),
  };
  return {
    mockStore: store,
    mockClient: client,
    mockHosts: { value: [{ serverId: "s1", label: "local" }] as { serverId: string; label: string }[] },
  };
});

let isConnectedOverride = true;

vi.mock("@/runtime/host-runtime", () => ({
  getHostRuntimeStore: () => mockStore,
  useHosts: () => mockHosts.value,
  isHostRuntimeConnected: () => isConnectedOverride,
}));

function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false },
    },
  });
}

function renderAgentsHook(serverId?: string) {
  const queryClient = createQueryClient();
  const wrapper = ({ children }: { children: React.ReactNode }) =>
    React.createElement(QueryClientProvider, { client: queryClient }, children);

  return renderHook(() => useAggregatedTmuxAgents({serverId}), { wrapper });
}

beforeEach(() => {
  mockStore.getClient.mockReturnValue(mockClient);
  mockStore.getSnapshot.mockReturnValue({ connectionStatus: "online" });
  mockClient.getConnectionState.mockReturnValue({ status: "connected" });
  mockClient.tmuxListAgents.mockResolvedValue({
    agents: [],
    error: null,
  });
  mockHosts.value = [{ serverId: "s1", label: "local" }];
  isConnectedOverride = true;
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("useAggregatedTmuxAgents", () => {
  it("only fetches panes belonging to the selected host", async () => {
    mockHosts.value = [{serverId: "s1", label: "local"}, {serverId: "s2", label: "remote"}];
    mockStore.getClient.mockClear();
    const {result} = renderAgentsHook("s2");
    await waitFor(() => expect(result.current.isInitialLoad).toBe(false));
    expect(mockStore.getClient).toHaveBeenCalledWith("s2");
    expect(mockStore.getClient).not.toHaveBeenCalledWith("s1");
  });

  it("reports isInitialLoad true while queries are disabled (no connected host)", () => {
    isConnectedOverride = false;
    mockStore.getClient.mockReturnValue(null);

    const { result } = renderAgentsHook();

    // BUG: isInitialLoad should be true here because no data exists and
    // no query is running. The dashboard should show "Scanning tmux panes..."
    // not the empty state.
    expect(result.current.isInitialLoad).toBe(true);
    expect(result.current.agents).toEqual([]);
  });

  it("reports isInitialLoad true while first fetch is in flight", async () => {
    let resolveFetch: (value: { agents: { agentName: string; sessionName: string; windowName: string; paneId: string; paneIndex: number; panePid: number; currentCmd: string; workingDir: string; serverId: string; serverLabel: string }[]; error: null }) => void;
    const fetchPromise = new Promise<{
      agents: { agentName: string; sessionName: string; windowName: string; paneId: string; paneIndex: number; panePid: number; currentCmd: string; workingDir: string; serverId: string; serverLabel: string }[];
      error: null;
    }>((resolve) => {
      resolveFetch = resolve;
    });
    mockClient.tmuxListAgents.mockReturnValue(fetchPromise);

    const { result } = renderAgentsHook();

    expect(result.current.isInitialLoad).toBe(true);

    resolveFetch!({
      agents: [
        {
          agentName: "claude",
          sessionName: "dev",
          windowName: "main",
          paneId: "%0",
          paneIndex: 0,
          panePid: 100,
          currentCmd: "claude",
          workingDir: "/home",
          serverId: "s1",
          serverLabel: "local",
        },
      ],
      error: null,
    });

    await waitFor(() => {
      expect(result.current.isInitialLoad).toBe(false);
      expect(result.current.agents).toHaveLength(1);
    });
  });

  it("reports isInitialLoad false after empty result from connected host", async () => {
    mockClient.tmuxListAgents.mockResolvedValue({ agents: [], error: null });

    const { result } = renderAgentsHook();

    await waitFor(() => {
      expect(result.current.isInitialLoad).toBe(false);
    });

    expect(result.current.agents).toEqual([]);
  });

  it("returns agents from connected hosts", async () => {
    mockClient.tmuxListAgents.mockResolvedValue({
      agents: [
        {
          agentName: "claude",
          sessionName: "dev",
          windowName: "main",
          paneId: "%0",
          paneIndex: 0,
          panePid: 100,
          currentCmd: "claude",
          workingDir: "/home",
          serverId: "s1",
          serverLabel: "local",
        },
      ],
      error: null,
    });

    const { result } = renderAgentsHook();

    await waitFor(() => {
      expect(result.current.agents).toHaveLength(1);
      expect(result.current.agents[0].agentName).toBe("claude");
    });
  });

  it("isInitialLoad stays true until fetch completes with no data", async () => {
    let resolveFetch: (value: { agents: never[]; error: null }) => void;
    const fetchPromise = new Promise<{ agents: never[]; error: null }>((resolve) => {
      resolveFetch = resolve;
    });
    mockClient.tmuxListAgents.mockReturnValue(fetchPromise);

    const { result } = renderAgentsHook();

    // While fetch is in flight, isInitialLoad should be true
    expect(result.current.isInitialLoad).toBe(true);
    expect(result.current.isLoading).toBe(true);

    // Complete the fetch with empty result
    resolveFetch!({ agents: [], error: null });

    await waitFor(() => {
      expect(result.current.isInitialLoad).toBe(false);
      expect(result.current.isLoading).toBe(false);
    });
  });

  describe("sort by lastContentChange descending", () => {
    it("sorts agents by lastContentChange descending (newest first)", async () => {
      mockClient.tmuxListAgents.mockResolvedValue({
        agents: [
          { agentName: "alpha", sessionName: "s1", windowName: "w1", paneId: "%0", paneIndex: 0, panePid: 100, currentCmd: "claude", workingDir: "/tmp", lastContentChange: 1000 },
          { agentName: "beta", sessionName: "s2", windowName: "w1", paneId: "%1", paneIndex: 0, panePid: 200, currentCmd: "claude", workingDir: "/tmp", lastContentChange: 3000 },
          { agentName: "gamma", sessionName: "s3", windowName: "w1", paneId: "%2", paneIndex: 0, panePid: 300, currentCmd: "claude", workingDir: "/tmp", lastContentChange: 2000 },
        ],
        error: null,
      });

      const { result } = renderAgentsHook();

      await waitFor(() => {
        expect(result.current.agents).toHaveLength(3);
      });
      expect(result.current.agents[0].agentName).toBe("beta");
      expect(result.current.agents[1].agentName).toBe("gamma");
      expect(result.current.agents[2].agentName).toBe("alpha");
    });

    it("falls back to agentName when lastContentChange is equal", async () => {
      mockClient.tmuxListAgents.mockResolvedValue({
        agents: [
          { agentName: "zebra", sessionName: "s1", windowName: "w1", paneId: "%0", paneIndex: 0, panePid: 100, currentCmd: "claude", workingDir: "/tmp", lastContentChange: 5000 },
          { agentName: "alpha", sessionName: "s2", windowName: "w1", paneId: "%1", paneIndex: 0, panePid: 200, currentCmd: "claude", workingDir: "/tmp", lastContentChange: 5000 },
        ],
        error: null,
      });

      const { result } = renderAgentsHook();

      await waitFor(() => {
        expect(result.current.agents).toHaveLength(2);
      });
      expect(result.current.agents[0].agentName).toBe("alpha");
      expect(result.current.agents[1].agentName).toBe("zebra");
    });

    it("treats missing lastContentChange as 0 (sorts last)", async () => {
      mockClient.tmuxListAgents.mockResolvedValue({
        agents: [
          { agentName: "no-activity", sessionName: "s1", windowName: "w1", paneId: "%0", paneIndex: 0, panePid: 100, currentCmd: "claude", workingDir: "/tmp" },
          { agentName: "has-activity", sessionName: "s2", windowName: "w1", paneId: "%1", paneIndex: 0, panePid: 200, currentCmd: "claude", workingDir: "/tmp", lastContentChange: 9000 },
        ],
        error: null,
      });

      const { result } = renderAgentsHook();

      await waitFor(() => {
        expect(result.current.agents).toHaveLength(2);
      });
      expect(result.current.agents[0].agentName).toBe("has-activity");
      expect(result.current.agents[1].agentName).toBe("no-activity");
    });

    it("sorts otherPanes by lastContentChange descending", async () => {
      mockClient.tmuxListAgents.mockResolvedValue({
        agents: [],
        otherPanes: [
          { sessionName: "old", windowName: "w1", paneId: "%0", paneIndex: 0, panePid: 100, currentCmd: "bash", workingDir: "/tmp", lastContentChange: 100 },
          { sessionName: "new", windowName: "w1", paneId: "%1", paneIndex: 0, panePid: 200, currentCmd: "bash", workingDir: "/tmp", lastContentChange: 9000 },
          { sessionName: "mid", windowName: "w1", paneId: "%2", paneIndex: 0, panePid: 300, currentCmd: "bash", workingDir: "/tmp", lastContentChange: 5000 },
        ],
        error: null,
      });

      const { result } = renderAgentsHook();

      await waitFor(() => {
        expect(result.current.otherPanes).toHaveLength(3);
      });
      expect(result.current.otherPanes[0].sessionName).toBe("new");
      expect(result.current.otherPanes[1].sessionName).toBe("mid");
      expect(result.current.otherPanes[2].sessionName).toBe("old");
    });

    it("falls back to sessionName for otherPanes when lastContentChange is equal", async () => {
      mockClient.tmuxListAgents.mockResolvedValue({
        agents: [],
        otherPanes: [
          { sessionName: "zebra", windowName: "w1", paneId: "%0", paneIndex: 0, panePid: 100, currentCmd: "bash", workingDir: "/tmp", lastContentChange: 5000 },
          { sessionName: "alpha", windowName: "w1", paneId: "%1", paneIndex: 0, panePid: 200, currentCmd: "bash", workingDir: "/tmp", lastContentChange: 5000 },
        ],
        error: null,
      });

      const { result } = renderAgentsHook();

      await waitFor(() => {
        expect(result.current.otherPanes).toHaveLength(2);
      });
      expect(result.current.otherPanes[0].sessionName).toBe("alpha");
      expect(result.current.otherPanes[1].sessionName).toBe("zebra");
    });
  });

  describe("input history", () => {
    it("sorts input history by count descending, then most recent lastUsed", async () => {
      mockClient.tmuxListAgents.mockResolvedValue({
        agents: [],
        error: null,
        inputHistory: [
          { text: "fix lint", count: 2, lastUsed: "2026-08-09T00:00:00Z" },
          { text: "continue", count: 5, lastUsed: "2026-08-08T00:00:00Z" },
          { text: "ship it", count: 2, lastUsed: "2026-08-10T00:00:00Z" },
        ],
      });

      const { result } = renderAgentsHook();

      await waitFor(() => {
        expect(result.current.inputHistory).toHaveLength(3);
      });
      expect(result.current.inputHistory.map((e) => e.text)).toEqual(["continue", "ship it", "fix lint"]);
      expect(result.current.inputHistory[0].serverId).toBe("s1");
    });

    it("merges identical inputs across hosts by summing counts", async () => {
      const remoteClient = {
        tmuxListAgents: vi.fn().mockResolvedValue({
          agents: [],
          error: null,
          inputHistory: [{ text: "continue", count: 3, lastUsed: "2026-08-11T00:00:00Z" }],
        }),
        getConnectionState: vi.fn().mockReturnValue({ status: "connected" }),
      };
      mockClient.tmuxListAgents.mockResolvedValue({
        agents: [],
        error: null,
        inputHistory: [
          { text: "continue", count: 2, lastUsed: "2026-08-09T00:00:00Z" },
          { text: "local only", count: 1, lastUsed: "2026-08-09T00:00:00Z" },
        ],
      });
      mockHosts.value = [
        { serverId: "s1", label: "local" },
        { serverId: "s2", label: "remote" },
      ];
      mockStore.getClient.mockImplementation((serverId: string) =>
        serverId === "s2" ? remoteClient : mockClient,
      );

      const { result } = renderAgentsHook();

      await waitFor(() => {
        expect(result.current.inputHistory).toHaveLength(2);
      });
      const merged = result.current.inputHistory[0];
      expect(merged.text).toBe("continue");
      expect(merged.count).toBe(5);
      // Server attribution follows the most recent lastUsed.
      expect(merged.lastUsed).toBe("2026-08-11T00:00:00Z");
      expect(merged.serverId).toBe("s2");
    });
  });
});

describe("computeTmuxAgentsRefetchInterval", () => {
  const agent = {
    sessionName: "work",
    windowName: "main",
    paneId: "%1",
    paneIndex: 0,
    panePid: 42,
    agentName: "claude",
    currentCmd: "claude",
    workingDir: "/tmp",
    status: "idle",
    lastContentChange: 1_000,
    lastContentChangeAgo: "just now",
  };
  const base = {
    agents: [agent],
    otherPanes: [],
    commandHistory: [{ agentName: "claude", launchCmd: "claude", lastSeen: "2026-11-04T00:00:00Z" }],
    inputHistory: [],
    error: null,
  };

  it("ignores daemon-derived volatile fields when deciding whether data changed", () => {
    const t0 = 1_000_000;
    const query = { state: { data: base as unknown } };
    expect(computeTmuxAgentsRefetchInterval(query, t0)).toBe(1000);

    // Every scan rewrites lastSeen and "N ago" strings; that must not keep polling hot.
    query.state.data = {
      ...base,
      agents: [{ ...agent, lastContentChangeAgo: "1m ago" }],
      commandHistory: [{ agentName: "claude", launchCmd: "claude", lastSeen: "2026-11-04T00:00:01Z" }],
    };
    expect(computeTmuxAgentsRefetchInterval(query, t0 + 11_000)).toBe(5000);
  });

  it("returns to the active interval when pane state actually changes", () => {
    const t0 = 1_000_000;
    const query = { state: { data: base as unknown } };
    computeTmuxAgentsRefetchInterval(query, t0);
    expect(computeTmuxAgentsRefetchInterval(query, t0 + 11_000)).toBe(5000);

    query.state.data = {
      ...base,
      agents: [{ ...agent, status: "running", lastContentChange: 2_000 }],
    };
    expect(computeTmuxAgentsRefetchInterval(query, t0 + 12_000)).toBe(1000);
  });
});
