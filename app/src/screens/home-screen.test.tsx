/** @vitest-environment jsdom */
import React from "react";
import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { HomeScreen } from "./home-screen";

const state = vi.hoisted(() => ({
  phase: "offline",
  tasks: [] as Record<string, string>[],
  navigate: vi.fn(),
  closeDrawer: vi.fn(),
  retryConnection: vi.fn(async () => {}),
  hosts: [
    { serverId: "alpha", label: "Studio.local", connections: [{ type: "relay" }] },
    { serverId: "beta", label: "Laptop.local", connections: [{ type: "directTcp" }] },
  ],
}));
vi.mock("./tasks/use-tasks", () => ({ useTasks: () => ({
  count: 2, rows: state.tasks, connected: [state.hosts[0]],
}) }));
vi.mock("@/hooks/use-aggregated-agents", () => ({ useAggregatedAgents: () => ({ agents: [] }) }));
vi.mock("expo-router", () => ({ router: { navigate: state.navigate } }));
vi.mock("@/stores/panel-store", () => ({
  usePanelStore: { getState: () => ({ showMobileAgent: state.closeDrawer }) },
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHosts: () => state.hosts,
  getHostRuntimeStore: () => state,
  useHostAvailability: (id: string) => (id === "alpha" ? "online" : state.phase),
}));
vi.mock("@/stores/navigation-active-workspace-store", () => ({
  useLastNavigationWorkspaceRouteSelection: () => ({ serverId: "alpha", workspaceId: "src" }),
}));
vi.mock("@/stores/session-store", () => ({
  useSessionStore: (read: (s: unknown) => unknown) =>
    read({
      sessions: {
        alpha: {
          workspaces: new Map([["src", { name: "App", projectDisplayName: "Studio app" }]]),
        },
      },
    }),
}));
vi.mock("@/components/headers/screen-header", () => ({
  ScreenHeader: ({ left, right }: { left: React.ReactNode; right: React.ReactNode }) => (
    <header>
      {left}
      {right}
    </header>
  ),
}));
vi.mock("@/components/headers/screen-title", () => ({ ScreenTitle: "h1" }));
vi.mock("@/components/icons/solo-logo", () => ({ SoloLogo: () => null }));
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 10, left: 0, right: 0 }),
}));
vi.mock("react-native-unistyles", async () => {
  const { theme } = await import("@/styles/theme");
  return {
    StyleSheet: { create: (f: (t: typeof theme) => unknown) => f(theme) },
    useUnistyles: () => ({ theme }),
  };
});
vi.mock("react-native", () => {
  const View = ({ children }: React.PropsWithChildren) => <div>{children}</div>;
  return {
    View,
    ScrollView: View,
    Text: View,
    Pressable: ({
      children,
      onPress,
      accessibilityLabel,
    }: React.PropsWithChildren<{ onPress: () => void; accessibilityLabel: string }>) => (
      <button aria-label={accessibilityLabel} onClick={onPress}>
        {children}
      </button>
    ),
  };
});
vi.mock("lucide-react-native", () =>
  Object.fromEntries(
    "ArrowRight Bot Calendar ChevronRight FolderOpen Gauge History Inbox Lightbulb Monitor Repeat Settings Terminal"
      .split(" ")
      .map((key) => [key, () => null]),
  ),
);

afterEach(() => {
  state.phase = "offline";
  state.tasks = [];
  cleanup();
  state.navigate.mockClear();
  state.closeDrawer.mockClear();
});

it("opens the exact task behind an offline warning without retrying it", () => {
  state.tasks = [{ serverId: "beta", host: "Laptop", id: "b", source: "loop", status: "interrupted", title: "Fix" }];
  render(<HomeScreen />);
  fireEvent.click(screen.getByRole("button", { name: /Fix · Laptop · Saved · Last run interrupted/ }));
  expect(state.navigate).toHaveBeenCalledWith({
    pathname: "/tasks", params: { serverId: "beta", source: "loop", focusId: "b" },
  });
});

it("keeps host identity and connection state separate and opens the requested host", () => {
  render(<HomeScreen />);
  expect(screen.getByText("Online")).toBeTruthy();
  expect(screen.getByText("Offline")).toBeTruthy();
  expect(document.body.textContent).not.toContain("alpha");
  fireEvent.click(screen.getByRole("button", { name: "Projects on Laptop.local" }));
  expect(state.closeDrawer).toHaveBeenCalledBefore(state.navigate);
  expect(state.navigate).toHaveBeenCalledWith("/h/beta/open-project");
  fireEvent.click(screen.getByRole("button", { name: "Recent on Studio.local" }));
  expect(state.navigate).toHaveBeenCalledWith("/h/alpha/sessions");
});
it("links to the saved workspace and cross-host task list", () => {
  render(<HomeScreen />);
  fireEvent.click(screen.getByRole("button", { name: /Continue/ }));
  expect(state.navigate).toHaveBeenCalledWith("/h/alpha/workspace/src");
  for (const [name, path] of [
    ["Inbox", "/dashboard"],
    ["Agent Center", "/agent-center"],
    ["Usage", "/usage"],
    ["Ideas", "/ideas"],
    ["Tasks", "/tasks"],
    ["Settings", "/settings"],
  ]) {
    fireEvent.click(screen.getByRole("button", { name }));
    expect(state.navigate).toHaveBeenLastCalledWith(path);
  }
  expect(state.closeDrawer).toHaveBeenCalledTimes(7);
});

it("keeps brief outages quiet and only offers retry after confirmation", () => {
  state.phase = "silent";
  const { rerender } = render(<HomeScreen />);
  expect(screen.queryByText(/Offline|Reconnecting|Retry/)).toBeNull();
  state.phase = "reconnecting";
  rerender(<HomeScreen key={state.phase} />);
  expect(screen.getByText("Reconnecting…")).toBeTruthy();
  expect(screen.queryByText("Retry")).toBeNull();
  state.phase = "offline";
  rerender(<HomeScreen key={state.phase} />);
  expect(screen.getByText("Offline")).toBeTruthy();
  expect(screen.getByText("Retry")).toBeTruthy();
});

it("offers retry only on the disconnected host", async () => {
  render(<HomeScreen />);
  expect(screen.getByText("Direct")).toBeTruthy();
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  });
  expect(state.retryConnection).toHaveBeenCalledWith("beta");
});
