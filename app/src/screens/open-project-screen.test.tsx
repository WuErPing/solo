/** @vitest-environment jsdom */
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { DaemonClient } from "@server/client/daemon-client";
import { useSessionStore, type WorkspaceDescriptor } from "@/stores/session-store";
import { useSidebarOrderStore } from "@/stores/sidebar-order-store";
import { useSidebarCollapsedSectionsStore } from "@/stores/sidebar-collapsed-sections-store";
import { OpenProjectScreen } from "./open-project-screen";

const navigate = vi.hoisted(() => vi.fn());
vi.mock("expo-router", () => ({ router: { navigate } }));
vi.mock("@/runtime/host-runtime", () => ({
  useHosts: () => [{ serverId: "alpha", label: "Studio.local" }],
  useHostRuntimeIsConnected: () => true,
}));
vi.mock("@/hooks/use-aggregated-agents", () => ({ useAggregatedAgents: () => ({ agents: [] }) }));
vi.mock("@/hooks/use-is-local-daemon", () => ({ useIsLocalDaemon: () => false }));
vi.mock("@/hooks/use-open-project-picker", () => ({ useOpenProjectPicker: () => vi.fn() }));
vi.mock("@/stores/panel-store", () => ({ usePanelStore: () => vi.fn() }));
vi.mock("@/stores/navigation-active-workspace-store", () => ({
  useLastNavigationWorkspaceRouteSelection: () => ({ serverId: "alpha", workspaceId: "w0" }),
}));
vi.mock("@/components/headers/menu-header", () => ({
  MenuHeader: ({ title, rightContent }: { title: string; rightContent: React.ReactNode }) => (
    <header>
      {title}
      {rightContent}
    </header>
  ),
}));
vi.mock("@/components/workbench-nav", () => ({ WorkbenchNav: () => null }));
vi.mock("@/components/icons/solo-logo", () => ({ SoloLogo: () => null }));
vi.mock("@/components/ui/button", () => ({
  Button: ({ children }: React.PropsWithChildren) => <button>{children}</button>,
}));
vi.mock("@/components/desktop/titlebar-drag-region", () => ({ TitlebarDragRegion: () => null }));
vi.mock("@/desktop/components/pair-device-modal", () => ({ PairDeviceModal: () => null }));
vi.mock("@/constants/layout", () => ({
  useIsCompactFormFactor: () => true,
  HEADER_INNER_HEIGHT: 48,
  HEADER_INNER_HEIGHT_MOBILE: 56,
  HEADER_TOP_PADDING_MOBILE: 8,
}));
vi.mock("lucide-react-native", () => ({
  FolderOpen: () => null,
  Smartphone: () => null,
  ChevronRight: () => null,
  ChevronDown: () => null,
}));
vi.mock("react-native-unistyles", () => ({
  StyleSheet: { create: () => ({}) },
  useUnistyles: () => ({ theme: { colors: {} } }),
}));
vi.mock("react-native", () => {
  const Element = ({
    children,
    testID,
    onPress,
  }: React.PropsWithChildren<{ testID?: string; onPress?: () => void }>) => (
    <div data-testid={testID} onClick={onPress}>
      {children}
    </div>
  );
  return {
    Platform: { OS: "web" },
    View: Element,
    Text: Element,
    Pressable: Element,
    FlatList: ({
      data,
      renderItem,
      ListHeaderComponent,
      ListEmptyComponent,
      ListFooterComponent,
    }: {
      data: { projectKey: string }[];
      renderItem: (x: { item: unknown }) => React.ReactNode;
      ListHeaderComponent: React.ReactNode;
      ListEmptyComponent: React.ReactNode;
      ListFooterComponent: React.ReactNode;
    }) => (
      <>
        {ListHeaderComponent}
        {data.length === 0 && ListEmptyComponent}
        {data.map((item) => (
          <div key={item.projectKey}>{renderItem({ item })}</div>
        ))}
        {ListFooterComponent}
      </>
    ),
  };
});

function seedHost(id: string, entries: [string, string][]) {
  const store = useSessionStore.getState();
  store.initializeSession(id, null as unknown as DaemonClient);
  const workspaces = entries.map(
    ([projectId, key]): WorkspaceDescriptor => ({
      id: key,
      projectId,
      projectDisplayName: projectId,
      projectRootPath: "/" + projectId,
      workspaceDirectory: "/" + projectId + "/" + key,
      projectKind: "git",
      workspaceKind: "local_checkout",
      name: key,
      status: "done",
      scripts: [],
    }),
  );
  store.setWorkspaces(id, new Map(workspaces.map((w) => [w.id, w])));
  store.setHasHydratedWorkspaces(id, true);
}
afterEach(() => {
  cleanup();
  for (const host of ["alpha", "beta"]) useSessionStore.getState().clearSession(host);
  useSidebarOrderStore.setState({
    projectOrderByServerId: {},
    workspaceOrderByServerAndProject: {},
  });
  useSidebarCollapsedSectionsStore.setState({ collapsedProjectKeys: new Set() });
  navigate.mockClear();
});

it("shows every host project once in sidebar order, including the Continue target", () => {
  seedHost("alpha", [
    ["a", "w0"],
    ["b", "w1"],
    ["c", "w2"],
    ["d", "w3"],
    ["e", "w4"],
    ["f", "w5"],
    ["a", "w6"],
  ]);
  seedHost("beta", [["other", "w0"]]);
  const order = ["f", "c", "a", "b", "e", "d"];
  useSidebarOrderStore.getState().setProjectOrder("alpha", order);
  render(<OpenProjectScreen serverId="alpha" />);
  const rowIds = () => screen.getAllByTestId(/^open-project-row-/).map((row) => row.dataset.testid);
  expect(rowIds()).toEqual(order.map((key) => "open-project-row-" + key));
  expect(screen.getByText("Projects (6)")).toBeTruthy();
  fireEvent.click(screen.getByTestId("open-project-continue"));
  expect(navigate).toHaveBeenLastCalledWith("/h/alpha/workspace/w0");
  fireEvent.click(screen.getByTestId("open-project-row-f"));
  expect(navigate).toHaveBeenLastCalledWith("/h/alpha/workspace/w5");
  act(() => {
    useSidebarOrderStore.getState().setProjectOrder("alpha", [...order].reverse());
  });
  expect(rowIds()).toEqual([...order].reverse().map((key) => "open-project-row-" + key));
});

it("shares workspace ordering and collapsed state with the drawer without changing the count", () => {
  seedHost("alpha", [
    ["a", "main"],
    ["a", "topic"],
  ]);
  useSidebarOrderStore.getState().setWorkspaceOrder("alpha", "a", ["alpha:topic", "alpha:main"]);
  render(<OpenProjectScreen serverId="alpha" />);
  expect(screen.getAllByTestId(/^open-project-workspace-/).map((n) => n.dataset.testid)).toEqual([
    "open-project-workspace-topic",
    "open-project-workspace-main",
  ]);
  fireEvent.click(screen.getByTestId("open-project-row-a"));
  expect(useSidebarCollapsedSectionsStore.getState().collapsedProjectKeys.has("a")).toBe(true);
  expect(screen.queryByTestId("open-project-workspace-topic")).toBeNull();
  expect(screen.getByText("Projects (1)")).toBeTruthy();
  act(() => {
    useSidebarCollapsedSectionsStore.getState().toggleProjectCollapsed("a");
  });
  fireEvent.click(screen.getByTestId("open-project-workspace-topic"));
  expect(navigate).toHaveBeenLastCalledWith("/h/alpha/workspace/topic");
});

it("leaves a new host empty even when a different host has workspaces", () => {
  seedHost("alpha", []);
  seedHost("beta", [["other", "w0"]]);
  render(<OpenProjectScreen serverId="alpha" />);
  expect(screen.getByText("Projects (0)")).toBeTruthy();
  expect(screen.getByText("Add a project")).toBeTruthy();
  expect(screen.queryByTestId("open-project-continue")).toBeNull();
  expect(screen.queryByTestId(/^open-project-row-/)).toBeNull();
});
