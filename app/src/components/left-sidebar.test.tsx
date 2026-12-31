/**
 * @vitest-environment jsdom
 */
import { nativeDomProps } from "../../test-stubs/native-dom";
import React from "react";
import { BackHandler } from "react-native";
import { act } from "@testing-library/react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { panelState, useSidebarWorkspacesListMock, newAgentActionMock, theme } = vi.hoisted(() => {
  const hoistedPanelState = {
    isOpen: false,
    showMobileAgent: vi.fn(),
  };

  return {
    panelState: hoistedPanelState,
    useSidebarWorkspacesListMock: vi.fn(),
    newAgentActionMock: vi.fn(),
    theme: {
      spacing: { 0: 0, 0.5: 2, 1: 4, 1.5: 6, 2: 8, 3: 12, 4: 16, 5: 20 },
      iconSize: { sm: 14, md: 18, lg: 22 },
      borderWidth: { 1: 1 },
      borderRadius: { sm: 4, md: 6, lg: 8, full: 999 },
      fontSize: { xs: 11, sm: 13, base: 15 },
      fontWeight: { normal: "400", medium: "500", semibold: "600" },
      colors: {
        surfaceSidebar: "#111",
        surface1: "#111",
        surface2: "#222",
        surface3: "#333",
        surface4: "#444",
        foreground: "#fff",
        foregroundMuted: "#aaa",
        border: "#555",
        borderAccent: "#666",
        accent: "#0a84ff",
        accentForeground: "#fff",
        palette: {
          green: { 400: "#30d158", 500: "#34c759" },
          amber: { 500: "#ffd60a" },
          red: { 500: "#ff453a" },
          blue: { 500: "#0a84ff" },
          purple: { 500: "#bf5af2" },
          orange: { 500: "#ff9f0a" },
          teal: { 200: "#99f6e4" },
          yellow: { 400: "#fbbf24" },
        },
      },
    },
  };
});

vi.mock("react-native-unistyles", () => ({
  StyleSheet: {
    absoluteFillObject: {},
    create: (factory: unknown) => (typeof factory === "function" ? factory(theme) : factory),
  },
  useUnistyles: () => ({ theme }),
}));

vi.mock("react-native-reanimated", () => ({
  default: {
    View: (props: Record<string, unknown>) => React.createElement("div", nativeDomProps(props)),
  },
  Extrapolation: { CLAMP: "clamp" },
  interpolate: () => 0,
  runOnJS: (fn: (...args: unknown[]) => unknown) => fn,
  useAnimatedStyle: (factory: () => unknown) => factory(),
  useSharedValue: (value: unknown) => ({ value }),
}));

vi.mock("react-native-gesture-handler", () => {
  const chain = {
    enabled: () => chain,
    hitSlop: () => chain,
    manualActivation: () => chain,
    onTouchesDown: () => chain,
    onTouchesMove: () => chain,
    onStart: () => chain,
    onUpdate: () => chain,
    onEnd: () => chain,
    onFinalize: () => chain,
    withRef: () => chain,
  };
  return {
    Gesture: { Pan: () => chain },
    GestureDetector: ({ children }: { children: React.ReactNode }) => children,
  };
});

vi.mock("lucide-react-native", () => {
  const createIcon = (name: string) => (props: Record<string, unknown>) =>
    React.createElement("span", { ...props, "data-icon": name });
  return {
    House: createIcon("House"),
    Lightbulb: createIcon("Lightbulb"),
    Calendar: createIcon("Calendar"),
    FolderPlus: createIcon("FolderPlus"),
    Gauge: createIcon("Gauge"),
    LayoutDashboard: createIcon("LayoutDashboard"),
    MessagesSquare: createIcon("MessagesSquare"),
    Pin: createIcon("Pin"),
    PinOff: createIcon("PinOff"),
    Plus: createIcon("Plus"),
    RefreshCw: createIcon("RefreshCw"),
    Repeat: createIcon("Repeat"),
    Settings: createIcon("Settings"),
    Terminal: createIcon("Terminal"),
    Users: createIcon("Users"),
    X: createIcon("X"),
  };
});

vi.mock("expo-router", () => ({
  router: { navigate: vi.fn(), dismissTo: vi.fn() },
  usePathname: () => "/hosts/srv",
}));

vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));

vi.mock("@/constants/layout", () => ({
  useIsCompactFormFactor: () => true,
}));

vi.mock("@/constants/platform", () => ({
  isWeb: false,
  isNative: true,
}));

vi.mock("@/stores/panel-store", () => ({
  MIN_SIDEBAR_WIDTH: 260,
  MAX_SIDEBAR_WIDTH: 420,
  selectIsAgentListOpen: (state: typeof panelState) => state.isOpen,
  usePanelStore: (selector: (state: typeof panelState) => unknown) => selector(panelState),
}));

vi.mock("@/runtime/host-runtime", () => ({
  useHosts: () => [{ serverId: "srv", label: "Local" }],
  useHostAvailability: () => "online",
}));

vi.mock("@/hooks/use-sidebar-workspaces-list", () => ({
  useSidebarWorkspacesList: useSidebarWorkspacesListMock,
}));

vi.mock("@/hooks/use-sidebar-shortcut-model", () => ({
  useSidebarShortcutModel: () => ({
    collapsedProjectKeys: new Set<string>(),
    shortcutIndexByWorkspaceKey: new Map<string, number>(),
    toggleProjectCollapsed: vi.fn(),
  }),
}));

vi.mock("@/hooks/use-tmux-project-counts", () => ({
  useTmuxProjectCounts: () => new Map<string, number>(),
}));

vi.mock("@/hooks/use-loop-project-counts", () => ({
  useLoopProjectCounts: () => new Map<string, number>(),
}));

vi.mock("@/hooks/use-schedule-project-counts", () => ({
  useScheduleProjectCounts: () => new Map<string, number>(),
}));

vi.mock("@/contexts/sidebar-animation-context", () => ({
  useSidebarAnimation: () => ({
    translateX: { value: 0 },
    // Keep the animation at its open value, even as navigation closes the drawer.
    backdropOpacity: { value: 1 },
    windowWidth: 390,
    animateToOpen: vi.fn(),
    animateToClose: vi.fn(),
    isGesturing: { value: false },
    gestureAnimatingRef: { current: false },
    closeGestureRef: { current: undefined },
  }),
}));

vi.mock("@/hooks/use-shortcut-keys", () => ({
  useShortcutKeys: () => null,
}));

vi.mock("@/utils/desktop-window", () => ({
  useWindowControlsPadding: () => ({ top: 0 }),
}));

vi.mock("@/utils/host-routes", () => ({
  buildHostOpenProjectRoute: (serverId: string) => `/hosts/${serverId}/open-project`,
  buildHostSessionsRoute: (serverId: string) => `/hosts/${serverId}/sessions`,
  buildHostUsageRoute: (serverId: string) => `/hosts/${serverId}/usage`,
  buildSettingsRoute: () => "/settings",
  getAllHostsRoute: () => null,
  mapPathnameToServer: (_pathname: string, serverId: string) => `/hosts/${serverId}`,
  parseServerIdFromPathname: () => "srv",
}));

vi.mock("@/hooks/use-open-project-picker", () => ({
  useOpenProjectPicker: () => vi.fn(),
}));

vi.mock("@/hooks/use-new-agent-action", () => ({
  useNewAgentAction: () => newAgentActionMock,
}));

vi.mock("@/components/sidebar/sidebar-header-row", () => ({
  SidebarHeaderRow: ({
    badgeLabel,
    label,
    onPress,
    testID,
  }: {
    badgeLabel?: string;
    label: string;
    onPress?: () => void;
    testID?: string;
  }) =>
    React.createElement(
      "button",
      { type: "button", onClick: onPress, "data-testid": testID },
      label,
      badgeLabel,
    ),
}));

vi.mock("./sidebar-workspace-list", () => ({
  SidebarWorkspaceList: ({ projects }: { projects: { projectName: string }[] }) =>
    React.createElement(
      "div",
      { "data-testid": "sidebar-workspace-list" },
      projects.map((project) => project.projectName).join(","),
    ),
}));

vi.mock("./sidebar-agent-list-skeleton", () => ({
  SidebarAgentListSkeleton: () => React.createElement("div", null, "Loading"),
}));

vi.mock("@/components/ui/tooltip", () => ({
  Tooltip: ({ children }: { children: React.ReactNode }) =>
    React.createElement("div", null, children),
  TooltipContent: ({ children }: { children: React.ReactNode }) =>
    React.createElement("div", null, children),
  TooltipTrigger: ({ children }: { children: React.ReactNode }) =>
    React.createElement("div", null, children),
}));

vi.mock("@/components/ui/shortcut", () => ({
  Shortcut: () => React.createElement("span", null),
}));

vi.mock("@/components/ui/combobox", () => ({
  Combobox: () => null,
  ComboboxItem: ({ label }: { label: string }) => React.createElement("div", null, label),
}));

vi.stubGlobal("React", React);

import { router } from "expo-router";
import { LeftSidebar } from "./left-sidebar";

describe("LeftSidebar", () => {
  let root: Root | null = null;
  let container: HTMLElement | null = null;

  beforeEach(() => {
    panelState.isOpen = false;
    panelState.showMobileAgent.mockReset();
    useSidebarWorkspacesListMock.mockReset();
    useSidebarWorkspacesListMock.mockReturnValue({
      projects: [{ projectKey: "project-1", projectName: "Project 1", workspaces: [] }],
      isInitialLoad: false,
      isRevalidating: false,
      refreshAll: vi.fn(),
    });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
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
  });

  it("keeps the mobile workspace list subscribed while the sidebar is hidden", async () => {
    await act(async () => {
      root?.render(<LeftSidebar />);
    });

    expect(useSidebarWorkspacesListMock).toHaveBeenLastCalledWith({
      serverId: "srv",
      enabled: true,
    });
  });

  it("releases taps on Projects even if the drawer animation has not finished", async () => {
    panelState.isOpen = true;
    await act(async () => {
      root?.render(<LeftSidebar selectedAgentId="active" />);
    });
    const overlay = container!.firstElementChild!;
    expect(getComputedStyle(overlay).pointerEvents).toBe("auto");
    const projects = container!.querySelector<HTMLElement>('[data-testid="sidebar-projects"]')!;
    await act(async () => projects.click());
    expect(panelState.showMobileAgent).toHaveBeenCalledOnce();

    panelState.isOpen = false;
    await act(async () => {
      root?.render(<LeftSidebar />);
    });
    expect(container!.firstElementChild).toBe(overlay);
    expect(getComputedStyle(overlay).pointerEvents).toBe("none");
    expect(getComputedStyle(overlay.firstElementChild!).pointerEvents).toBe("none");
  });

  it("closes in place from the drawer or Android Back and stops handling Back once closed", async () => {
    const remove = vi.fn();
    const listen = vi.spyOn(BackHandler, "addEventListener").mockReturnValue({ remove });
    try {
      panelState.isOpen = true;
      await act(async () => root?.render(<LeftSidebar selectedAgentId="active" />));
      const close = container!.querySelector<HTMLElement>('[data-testid="sidebar-close"]');
      expect(close).not.toBeNull();
      await act(async () => close!.click());
      expect(panelState.showMobileAgent).toHaveBeenCalledOnce();
      expect(listen).toHaveBeenCalledWith("hardwareBackPress", expect.any(Function));
      const onBack = listen.mock.calls[0]![1];
      expect(onBack({ type: "hardwareBackPress", timeStamp: 0 })).toBe(true);
      expect(panelState.showMobileAgent).toHaveBeenCalledTimes(2);

      panelState.isOpen = false;
      await act(async () => root?.render(<LeftSidebar />));
      expect(remove).toHaveBeenCalledOnce();
      expect(listen).toHaveBeenCalledOnce();
    } finally {
      listen.mockRestore();
    }
  });

  it("closes the drawer and returns to the existing home screen", async () => {
    await act(async () => {
      root?.render(<LeftSidebar />);
    });
    const home = container?.querySelector<HTMLElement>('[data-testid="sidebar-home"]');
    expect(home).toBeTruthy();
    await act(async () => home?.click());
    expect(panelState.showMobileAgent).toHaveBeenCalledTimes(1);
    expect(router.dismissTo).toHaveBeenCalledWith("/home");
  });

  it("groups automation tools and keeps the inbox and recent sessions visible", async () => {
    await act(async () => {
      root?.render(<LeftSidebar />);
    });
    expect(container?.textContent).toContain("Inbox");
    expect(container?.textContent).toContain("Recent sessions");
    expect(container?.textContent).toContain("Automation");
    const projects = container?.querySelector<HTMLElement>('[data-testid="sidebar-projects"]');
    expect(projects?.textContent).toBe("Projects1");
    await act(async () => projects?.click());
    expect(router.navigate).toHaveBeenCalledWith("/hosts/srv/open-project");
  });

  it("renders the Usage entry and navigates to the active host's usage route", async () => {
    await act(async () => {
      root?.render(<LeftSidebar />);
    });

    const usageEntry = container?.querySelector('[data-testid="sidebar-usage"]');
    expect(usageEntry).not.toBeNull();
    expect(usageEntry?.getAttribute("aria-label")).toBe("Usage");

    await act(async () => {
      (usageEntry as HTMLElement).click();
    });

    expect(router.navigate).toHaveBeenCalledWith("/hosts/srv/usage");
  });

  it("starts a new agent from the sidebar and closes the mobile drawer", async () => {
    newAgentActionMock.mockReset();
    newAgentActionMock.mockResolvedValue(undefined);
    await act(async () => {
      root?.render(<LeftSidebar />);
    });

    const newAgentEntry = container?.querySelector('[data-testid="sidebar-new-agent"]');
    expect(newAgentEntry).not.toBeNull();
    expect(newAgentEntry?.textContent).toContain("New agent");

    await act(async () => {
      (newAgentEntry as HTMLElement).click();
    });

    expect(panelState.showMobileAgent).toHaveBeenCalledTimes(1);
    expect(newAgentActionMock).toHaveBeenCalledTimes(1);
  });
});
