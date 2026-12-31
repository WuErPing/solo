/**
 * @vitest-environment jsdom
 */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentHistoryResult } from "@/hooks/use-agent-history";
import { SessionsScreen } from "@/screens/sessions-screen";

const { historyResult, navigate } = vi.hoisted(() => ({
  historyResult: {
    current: null as AgentHistoryResult | null,
  },
  navigate: vi.fn(),
}));

vi.mock("@/runtime/host-runtime", () => ({
  useHostAvailability: () => "online",
  useHosts: () => [{ serverId: "server-1", label: "Studio.local" }],
}));

vi.mock("@/components/ui/combobox", () => ({ Combobox: () => null }));
vi.mock("@/components/headers/back-header", () => ({ BackHeader: () => null }));

vi.mock("react-native", () => ({
  Pressable: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
  View: ({ children, ...props }: React.PropsWithChildren<Record<string, unknown>>) =>
    React.createElement("div", props, children),
  Text: ({ children, ...props }: React.PropsWithChildren<Record<string, unknown>>) =>
    React.createElement("span", props, children),
}));

vi.mock("react-native-unistyles", () => {
  const theme = {
    borderRadius: { lg: 8, full: 999 },
    spacing: { 4: 16, 6: 24 },
    fontSize: { lg: 18 },
    colors: {
      surface0: "#111",
      foregroundMuted: "#999",
    },
  };

  return {
    StyleSheet: {
      create: (factory: unknown) => (typeof factory === "function" ? factory(theme) : factory),
    },
    useUnistyles: () => ({ theme }),
  };
});

vi.mock("expo-router", () => ({
  usePathname: () => "/h/server-1/sessions",
  router: {
    navigate,
  },
}));

vi.mock("@/hooks/use-is-focused", () => ({
  useIsFocused: () => true,
}));

vi.mock("lucide-react-native", () => ({
  FolderOpen: () => React.createElement("span", { "data-icon": "FolderOpen" }),
}));

vi.mock("@/components/headers/menu-header", () => ({
  MenuHeader: ({ titleAccessory }: { titleAccessory: React.ReactNode }) => <header>{titleAccessory}</header>,
}));

vi.mock("@/components/ui/button", () => ({
  Button: ({ children, onPress }: React.PropsWithChildren<{ onPress?: () => void }>) =>
    React.createElement("button", { type: "button", onClick: onPress }, children),
}));

vi.mock("@/components/ui/loading-spinner", () => ({
  LoadingSpinner: ({ color, size }: { color: string; size?: string }) =>
    React.createElement("div", {
      "data-color": color,
      "data-size": size,
      "data-testid": "sessions-loading-spinner",
    }),
}));

vi.mock("@/components/workbench-nav", () => ({ WorkbenchNav: () => null }));

vi.mock("@/components/agent-list", () => ({
  AgentList: ({ agents }: { agents: { id: string }[] }) =>
    React.createElement("div", {
      "data-first-agent": agents[0]?.id,
      "data-agent-count": agents.length,
      "data-testid": "agent-list",
    }),
}));

vi.mock("@/hooks/use-agent-history", () => ({
  useAgentHistory: () => {
    if (!historyResult.current) {
      throw new Error("Expected history result");
    }
    return historyResult.current;
  },
}));

vi.mock("@/utils/host-routes", () => ({
  getAllHostsRoute: () => null,
  buildHostOpenProjectRoute: (serverId: string) => `/h/${serverId}/open-project`,
}));

function makeHistoryResult(overrides: Partial<AgentHistoryResult> = {}): AgentHistoryResult {
  return {
    agents: [],
    error: null,
    isLoading: false,
    isInitialLoad: false,
    isRevalidating: false,
    hasMore: false,
    isLoadingMore: false,
    isLoadMoreError: false,
    refreshAll: vi.fn(),
    loadMore: vi.fn(),
    ...overrides,
  };
}

describe("SessionsScreen", () => {
  let container: HTMLElement | null = null;
  let root: Root | null = null;

  beforeEach(() => {
    vi.stubGlobal("React", React);
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    navigate.mockReset();
    historyResult.current = makeHistoryResult();
  });

  afterEach(() => {
    if (root) {
      act(() => {
        root?.unmount();
      });
    }
    root = null;
    container?.remove();
    container = null;
    historyResult.current = null;
    vi.unstubAllGlobals();
  });

  it("shows recently active sessions ahead of newer inactive sessions", () => {
    historyResult.current = makeHistoryResult({
      agents: [
        { id: "new", createdAt: new Date(2), lastActivityAt: new Date(2) },
        { id: "active", createdAt: new Date(1), lastActivityAt: new Date(3) },
      ] as AgentHistoryResult["agents"],
    });
    act(() => {
      root?.render(<SessionsScreen serverId="server-1" />);
    });
    expect(container?.querySelector("[data-first-agent]")?.getAttribute("data-first-agent")).toBe(
      "active",
    );
  });

  it("shows the shared loader during the initial React Query history load", () => {
    historyResult.current = makeHistoryResult({ isInitialLoad: true, isLoading: true });

    act(() => {
      root?.render(<SessionsScreen serverId="server-1" />);
    });

    expect(container?.querySelector('[data-testid="sessions-loading-spinner"]')).not.toBeNull();
    expect(container?.textContent).not.toContain("No sessions yet");
    expect(container?.textContent).not.toContain("Projects");
  });

  it("shows a retry instead of an empty history when the first read fails", () => {
    const refreshAll = vi.fn();
    historyResult.current = makeHistoryResult({ error: "Read interrupted", refreshAll });
    act(() => root?.render(<SessionsScreen serverId="server-1" />));
    expect(container?.textContent).not.toContain("No sessions yet");
    expect(container?.textContent).toContain("Read interrupted");
    act(() => container?.querySelector("button")?.click());
    expect(refreshAll).toHaveBeenCalledOnce();
  });

  it("shows the empty state after history finishes loading with no sessions", () => {
    historyResult.current = makeHistoryResult();

    act(() => {
      root?.render(<SessionsScreen serverId="server-1" />);
    });

    expect(container?.querySelector('[data-testid="sessions-loading-spinner"]')).toBeNull();
    expect(container?.textContent).toContain("Studio.local");
    expect(container?.textContent).not.toContain("server-1");
    expect(container?.textContent).toContain("No sessions yet");
    expect(container?.textContent).toContain("Projects");
  });
});
