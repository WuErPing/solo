/**
 * @vitest-environment jsdom
 */
import React from "react";
import type { ComboboxProps } from "@/components/ui/combobox";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const {
  mockPush,
  mockSetSelectedAgent,
  mockTheme,
  mockCreateSession,
  mockKillSession,
  mockDeleteCommand,
  mockConfirmDialog,
} = vi.hoisted(() => ({
  mockPush: vi.fn(),
  mockSetSelectedAgent: vi.fn(),
  mockCreateSession: vi.fn().mockResolvedValue("test-session"),
  mockKillSession: vi.fn().mockResolvedValue(true),
  mockDeleteCommand: vi.fn().mockResolvedValue(true),
  mockConfirmDialog: vi.fn().mockResolvedValue(false),
  mockTheme: {
    borderRadius: { lg: 8, full: 999 },
    spacing: { 1: 4, 2: 8 },
    fontSize: { sm: 13 },
    colors: {
      background: "#000",
      foreground: "#fff",
      foregroundMuted: "#888",
      surface0: "#111",
      surface1: "#222",
      primary: "#0af",
      border: "#333",
      destructive: "#f00",
      terminal: {
        background: "#000",
        foreground: "#fff",
        black: "#000",
        red: "#f00",
        green: "#0f0",
        yellow: "#ff0",
        blue: "#00f",
        magenta: "#f0f",
        cyan: "#0ff",
        white: "#fff",
        brightBlack: "#888",
        brightRed: "#f88",
        brightGreen: "#8f8",
        brightYellow: "#ff8",
        brightBlue: "#88f",
        brightMagenta: "#f8f",
        brightCyan: "#8ff",
        brightWhite: "#fff",
      },
    },
  },
}));

const { replace, mockRetry } = vi.hoisted(() => ({ replace: vi.fn(), mockRetry: vi.fn() }));
const hosts = [{ serverId: "s1", label: "local" }, { serverId: "s2", label: "remote" }];
let configured = hosts;
let online = true;
let focused = true;
let projectDir: string | undefined;
let currentPath: string;
vi.mock("@/hooks/use-is-focused", () => ({ useIsFocused: () => focused }));
vi.mock("@/hooks/use-connected-hosts", () => ({
  useConnectedHostsSnapshot: () => online ? configured.map((h) => ({ serverId: h.serverId, serverLabel: h.label })) : [],
}));
vi.mock("expo-router", () => ({
  router: { push: mockPush, back: vi.fn(), replace },
  useLocalSearchParams: () => ({ dir: projectDir }),
  usePathname: () => currentPath,
}));

vi.mock("react-native-unistyles", () => ({
  StyleSheet: {
    create: (factory: unknown) => {
      if (typeof factory === "function") {
        return factory(mockTheme);
      }
      return factory;
    },
  },
  useUnistyles: () => ({ theme: mockTheme, rt: {}, breakpoint: undefined }),
  UnistylesRuntime: { setTheme: vi.fn(), themeName: "light" },
}));

vi.mock("lucide-react-native", () => {
  const icon = (name: string) => {
    const Component = (props: Record<string, unknown>) =>
      React.createElement("span", { "data-icon": name, ...props });
    Component.displayName = `Icon(${name})`;
    return Component;
  };
  return { Check: icon("Check"), Search: icon("Search"), Folder: icon("Folder"), ChevronDown: icon("ChevronDown"), Trash2: icon("Trash2"), Terminal: icon("Terminal"), Monitor: icon("Monitor"), RefreshCw: icon("RefreshCw"), SquareTerminal: icon("SquareTerminal"), Clock: icon("Clock"), ClipboardCopy: icon("ClipboardCopy"), Plus: icon("Plus"), Play: icon("Play"), X: icon("X") };
});

const { copy, statusQueries } = vi.hoisted(() => ({
  copy: vi.fn().mockResolvedValue(true),
  statusQueries: vi.fn(),
}));
vi.mock("expo-clipboard", () => ({ setStringAsync: copy }));
vi.mock("@/contexts/toast-context", () => ({
  useToast: () => ({ copied: vi.fn(), error: vi.fn(), show: vi.fn() }),
}));
vi.mock("@/components/ui/combobox", () => ({
  Combobox: ({ options, onSelect, open, renderOption, value }: ComboboxProps) =>
    open ? options.map((option) => {
      const onPress = () => onSelect(option.id);
      const selected = option.id === value;
      return renderOption ? (
        <React.Fragment key={option.id}>
          {renderOption({ option, onPress, selected, active: selected })}
        </React.Fragment>
      ) : (
        <button key={option.id} onClick={onPress}>{option.label}</button>
      );
    }) : null,
}));

vi.mock("@/components/workbench-nav", () => ({
  WorkbenchNav: ({serverId}: {serverId: string}) => React.createElement("span", null, `Workbench ${serverId}`),
}));

vi.mock("@/components/headers/menu-header", () => ({
  MenuHeader: ({ titleAccessory, rightContent }: { titleAccessory: React.ReactNode; rightContent?: React.ReactNode }) =>
    React.createElement("header", { "data-testid": "menu-header" }, titleAccessory, rightContent),
}));

vi.mock("@/components/headers/back-header", () => ({
  BackHeader: ({ titleAccessory, rightContent }: { titleAccessory: React.ReactNode; rightContent?: React.ReactNode }) =>
    React.createElement("div", { "data-testid": "back-header" }, titleAccessory, rightContent),
}));

vi.mock("@/constants/layout", () => ({
  useIsCompactFormFactor: () => false,
}));

vi.mock("@/app/_layout", () => ({
  useStoreReady: () => true,
}));

vi.mock("@/stores/tmux-agent-store", () => ({
  useTmuxAgentStore: (selector: (s: Record<string, unknown>) => unknown) =>
    selector({ setSelectedAgent: mockSetSelectedAgent }),
}));

// Fixed Unix timestamp for deterministic testing.
const MOCK_LAST_CONTENT_CHANGE = 1781625900;
// Daemon-provided strings (the authoritative display values).
const MOCK_EXPECTED_HHMM = "14:30";
const MOCK_EXPECTED_AGO = "5m ago";

const mockAgents = [
  {
    serverId: "s1", paneId: "%0", agentName: "claude", sessionName: "dev",
    windowName: "main", paneIndex: 0, panePid: 100, currentCmd: "claude",
    workingDir: "/a", serverLabel: "local", lastContentChange: MOCK_LAST_CONTENT_CHANGE,
    lastContentChangeHHMM: MOCK_EXPECTED_HHMM, lastContentChangeAgo: MOCK_EXPECTED_AGO,
  },
  {
    serverId: "s1", paneId: "%1", agentName: "pi", sessionName: "dev",
    windowName: "main", paneIndex: 1, panePid: 200, currentCmd: "node",
    workingDir: "/b", serverLabel: "local", lastContentChange: MOCK_LAST_CONTENT_CHANGE,
    lastContentChangeHHMM: MOCK_EXPECTED_HHMM, lastContentChangeAgo: MOCK_EXPECTED_AGO,
  },
];

const mockOtherPanes = [
  {
    serverId: "s1", paneId: "%3", sessionName: "dev", windowName: "main",
    paneIndex: 3, panePid: 400, currentCmd: "bash", workingDir: "/tmp",
    serverLabel: "local",
  },
  {
    serverId: "s1", paneId: "%4", sessionName: "dev", windowName: "tools",
    paneIndex: 0, panePid: 500, currentCmd: "vim", workingDir: "/code",
    serverLabel: "local",
  },
];

const mockExitedAgent = {
  serverId: "s1", paneId: "%2", agentName: "claude", sessionName: "dev",
  windowName: "main", paneIndex: 2, panePid: 300, currentCmd: "bash",
  workingDir: "/c", serverLabel: "local", status: "exited", lastContentChange: 0,
  lastContentChangeHHMM: MOCK_EXPECTED_HHMM, lastContentChangeAgo: MOCK_EXPECTED_AGO,
};

type MockAgent = (typeof mockAgents)[number] & { activity?: string; status?: string };
let agentsOverride: MockAgent[] = [];
let otherPanesOverride: typeof mockOtherPanes = [];
let commandHistoryOverride: {
  agentName: string;
  launchCmd: string;
  lastSeen: string;
  serverId: string;
  serverLabel: string;
}[] = [];
let isInitialLoadOverride = false;
let isLoadingOverride = false;
let errorOverride: string | null = null;
const mockRefreshAll = vi.fn();

const mockStatusLines = [
  { sessionName: "dev", serverId: "s1", statusLeft: "[#S]", statusCenter: "0:claude*", statusRight: "\"Analyze tmux session\" 22:45 06-Jun-26" },
];

vi.mock("@/hooks/use-tmux-agents", () => ({
  useAggregatedTmuxAgents: () => ({
    agents: agentsOverride,
    otherPanes: otherPanesOverride,
    commandHistory: commandHistoryOverride,
    isLoading: isLoadingOverride,
    isInitialLoad: isInitialLoadOverride,
    error: errorOverride,
    refreshAll: mockRefreshAll,
  }),
}));

vi.mock("@/hooks/use-tmux-status-lines", () => ({
  useTmuxStatusLines: (items: MockAgent[]) => { statusQueries(items); return mockStatusLines; },
  tmuxStatusLineQueryKey: (serverId: string, sessionName: string) => [
    "tmux-status-line",
    serverId,
    sessionName,
  ],
}));

vi.mock("@/hooks/use-tmux-capture-pane", () => ({
  tmuxCapturePanePanePrefix: (serverId: string, paneId: string) => [
    "tmux-capture-pane",
    serverId,
    paneId,
  ],
}));

vi.mock("@/hooks/use-tmux-new-session", () => ({
  useTmuxNewSession: () => ({
    createSession: mockCreateSession,
    isLoading: false,
    error: null,
  }),
}));

vi.mock("@/hooks/use-tmux-kill-session", () => ({
  useTmuxKillSession: () => ({
    killSession: mockKillSession,
    isLoading: false,
    error: null,
  }),
}));

vi.mock("@/hooks/use-tmux-delete-command-history", () => ({
  useTmuxDeleteCommandHistory: () => ({
    deleteCommand: mockDeleteCommand,
    isLoading: false,
    error: null,
  }),
}));

vi.mock("@/runtime/host-runtime", () => ({
  useHosts: () => configured,
  useHostAvailability: () => online ? "online" : "offline",
  useHostGroupAvailability: () => online ? "online" : "offline",
  getHostRuntimeStore: () => ({ retryConnection: mockRetry }),
}));

vi.mock("@/utils/confirm-dialog", () => ({
  confirmDialog: mockConfirmDialog,
}));

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { TmuxDashboardScreen } from "./tmux-dashboard-screen";

const testQueryClient = new QueryClient();

function renderScreen(serverId?: string) {
  currentPath = serverId ? `/h/${serverId}/tmux-dashboard` : "/tmux-dashboard";
  return render(<TmuxDashboardScreen serverId={serverId} />, {
    wrapper: ({ children }) => <QueryClientProvider client={testQueryClient}>{children}</QueryClientProvider>,
  });
}

describe("TmuxDashboardScreen", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    agentsOverride = [];
    otherPanesOverride = [];
    commandHistoryOverride = [];
    isInitialLoadOverride = false;
    isLoadingOverride = false;
    errorOverride = null;
    configured = hosts;
    projectDir = undefined;
    online = true;
    focused = true;
  });

  it("switches directly from a project to another host's tmux list even when offline", () => {
    projectDir = "/private/project";
    online = false;
    renderScreen("s1");
    fireEvent.click(screen.getByText("local"));
    expect(screen.getByTestId("switch-host-s2").textContent).toContain("Offline");
    fireEvent.click(screen.getByText("remote"));
    expect(replace).toHaveBeenCalledWith("/h/s2/tmux-dashboard");
    expect(mockCreateSession).not.toHaveBeenCalled();
  });

  it("preserves the current project on reselection and can switch to All hosts", () => {
    projectDir = "/private/project";
    renderScreen("s1");
    const trigger = screen.getByTestId("header-host-switcher");
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole("radio", { name: /local/, checked: true }));
    expect(replace).not.toHaveBeenCalled();
    expect(screen.queryByText("remote")).toBeNull();
    fireEvent.click(trigger);
    fireEvent.click(screen.getByText("All hosts"));
    expect(replace).toHaveBeenCalledWith("/tmux-dashboard");
  });

  it("opens a host workbench from the aggregate tmux title", () => {
    renderScreen();
    fireEvent.click(screen.getByText("All hosts"));
    fireEvent.click(screen.getByText("remote"));
    expect(replace).toHaveBeenCalledWith("/h/s2/tmux-dashboard");
  });

  it("keeps workbench navigation and session creation scoped to the route host", async () => {
    renderScreen("s2");
    expect(screen.getByTestId("menu-header").textContent).toContain("Tmux");
    expect(screen.queryByTestId("back-header")).toBeNull();
    expect(screen.getByText("Workbench s2")).toBeDefined();
    fireEvent.click(screen.getByText("New"));
    fireEvent.change(screen.getByPlaceholderText("session name"), {target: {value: "review"}});
    fireEvent.click(screen.getByText("Create"));
    await waitFor(() => expect(mockCreateSession).toHaveBeenCalledWith("s2", {name: "review"}));
  });

  it("offers an explicit host choice before creating a session in the global view", () => {
    renderScreen();
    expect(screen.getByTestId("back-header")).toBeDefined();
    fireEvent.click(screen.getByText("New"));
    fireEvent.click(screen.getByText("remote"));
    expect(mockCreateSession).not.toHaveBeenCalled();
  });

  it("refreshes tmux agents on launch to update command history storage", () => {
    agentsOverride = [];
    otherPanesOverride = [];
    renderScreen();
    expect(mockRefreshAll).toHaveBeenCalled();
  });

  it("shows empty state when no panes are detected", () => {
    agentsOverride = [];
    otherPanesOverride = [];
    renderScreen();
    expect(screen.getByText(/no tmux panes detected/i)).toBeDefined();
  });

  it("shows loading state when queries are disabled after browser refresh", () => {
    agentsOverride = [];
    isInitialLoadOverride = true;
    isLoadingOverride = true;
    renderScreen();
    expect(screen.getByText(/scanning tmux panes/i)).toBeDefined();
    expect(screen.queryByText(/no tmux panes detected/i)).toBeNull();
  });

  it("calls refreshAll when Refresh button is pressed", () => {
    agentsOverride = [];
    renderScreen();
    const refreshButton = screen.getByText("Refresh");
    fireEvent.click(refreshButton);
    expect(mockRefreshAll).toHaveBeenCalled();
  });

  it("renders agent cards and navigates on press", () => {
    agentsOverride = mockAgents;
    renderScreen();

    const claudeElements = screen.getAllByText("claude");
    // Second element is the agent card name (first is the name filter card)
    fireEvent.click(claudeElements[1]);

    expect(mockSetSelectedAgent).toHaveBeenCalledWith(mockAgents[0]);
    expect(mockPush).toHaveBeenCalledWith("/tmux-pane-xterm");
  });

  it("opens the text reader for an agent card", () => {
    agentsOverride = mockAgents;
    renderScreen();

    const readerButtons = screen.getAllByLabelText("Open text reader");
    fireEvent.click(readerButtons[0]);

    expect(mockSetSelectedAgent).toHaveBeenCalledWith(mockAgents[0]);
    expect(mockPush).toHaveBeenCalledWith("/tmux-pane");
  });

  it("opens the text reader for a non-agent pane card", () => {
    agentsOverride = [];
    otherPanesOverride = [mockOtherPanes[0]];
    renderScreen();

    fireEvent.click(screen.getByText(/Other Panes/));
    const readerButton = screen.getByLabelText("Open text reader");
    fireEvent.click(readerButton);

    expect(mockSetSelectedAgent).toHaveBeenCalledWith(mockOtherPanes[0]);
    expect(mockPush).toHaveBeenCalledWith("/tmux-pane");
  });

  it("renders agent session name badge and detail line", () => {
    agentsOverride = mockAgents;
    renderScreen();

    // Session name badge
    const sessionBadges = screen.getAllByText("dev");
    expect(sessionBadges.length).toBeGreaterThanOrEqual(2);

    // Window/pane sub-label
    expect(screen.getByText("W:main P:%0")).toBeDefined();
    expect(screen.getByText("W:main P:%1")).toBeDefined();

    // PID detail line
    expect(screen.getByText("PID:100")).toBeDefined();
    expect(screen.getByText("PID:200")).toBeDefined();
  });

  it("keeps live rows in place while updating their data and dropping closed panes", () => {
    agentsOverride = mockAgents;
    const view = renderScreen();
    const rerender = () => view.rerender(<TmuxDashboardScreen />);
    const pids = () => screen.getAllByText(/^PID:/).map(node => node.textContent);
    const busy = { ...mockAgents[1], activity: "busy" };
    agentsOverride = [busy, mockAgents[0], mockExitedAgent];
    rerender();
    expect(pids()).toEqual(["PID:100", "PID:200", "PID:300"]);
    expect(screen.getByText("busy")).toBeTruthy();
    agentsOverride = [mockExitedAgent, busy];
    rerender();
    expect(pids()).toEqual(["PID:200", "PID:300"]);
    fireEvent.click(screen.getAllByLabelText("Open text reader")[0]);
    expect(mockSetSelectedAgent).toHaveBeenCalledWith(busy);
  });

  it("reveals the newly created session when it arrives in a later scan", async () => {
    otherPanesOverride = mockOtherPanes;
    const view = renderScreen("s1");
    fireEvent.click(screen.getByText("New"));
    fireEvent.change(screen.getByPlaceholderText("session name"), { target: { value: "test-session" } });
    await act(async () => { fireEvent.click(screen.getByText("Create")); });
    const created = { ...mockOtherPanes[0], paneId: "%5", panePid: 600, sessionName: "test-session" };
    otherPanesOverride = [...mockOtherPanes, created];
    view.rerender(<TmuxDashboardScreen serverId="s1" />);
    expect(screen.getAllByText(/^PID:/)[0].textContent).toBe("PID:600");
  });

  it("renders only statusRight in agent cards (statusLeft and statusCenter are redundant with compact detail line)", () => {
    agentsOverride = mockAgents;
    renderScreen();

    // statusRight pane title and last content change time should be rendered
    expect(screen.getAllByText('"Analyze tmux session"').length).toBe(2);
    expect(screen.getAllByText(MOCK_EXPECTED_HHMM).length).toBe(2);

    // statusLeft and statusCenter should NOT be rendered (redundant with S:/W:/P:/PID:)
    expect(screen.queryByText("[#S]")).toBeNull();
    expect(screen.queryByText("0:claude*")).toBeNull();
  });

  it("renders exited agent with exited badge", () => {
    agentsOverride = [mockExitedAgent];
    renderScreen();
    expect(screen.getByText("exited")).toBeDefined();
    expect(screen.getAllByText("claude").length).toBeGreaterThanOrEqual(1);
  });

  it("renders mix of active and exited agents with correct count", () => {
    agentsOverride = [...mockAgents, mockExitedAgent];
    renderScreen();
    expect(screen.getByRole("tab", { name: "Agents (3)" })).toBeDefined();
    // Only one "exited" badge (the exited agent card)
    expect(screen.getAllByText("exited").length).toBe(1);
  });

  it("renders segmented toggle with Agents and Other Panes tabs", () => {
    agentsOverride = mockAgents;
    otherPanesOverride = mockOtherPanes;
    renderScreen();
    expect(screen.getByText(/Agents \(2\)/)).toBeDefined();
    expect(screen.getByText(/Other Panes \(2\)/)).toBeDefined();
  });

  it("switches to Other Panes tab and shows only non-agent panes", () => {
    agentsOverride = mockAgents;
    otherPanesOverride = mockOtherPanes;
    renderScreen();
    // Click "Other Panes" tab
    fireEvent.click(screen.getByText(/Other Panes/));
    // Should show non-agent pane commands (each appears as NameCard filter + PaneCard label)
    expect(screen.getAllByText("bash").length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText("vim").length).toBeGreaterThanOrEqual(1);
    // Should NOT show agent cards
    expect(screen.queryByText("claude")).toBeNull();
  });

  it("shows non-agent panes with session badge and detail", () => {
    agentsOverride = [];
    otherPanesOverride = [mockOtherPanes[0]];
    renderScreen();
    fireEvent.click(screen.getByText(/Other Panes/));
    expect(screen.getByText("dev")).toBeDefined();
    expect(screen.getByText("W:main P:%3")).toBeDefined();
    expect(screen.getByText("PID:400")).toBeDefined();
  });

  it("groups panes by command name in Other Panes tab", () => {
    agentsOverride = [];
    otherPanesOverride = mockOtherPanes;
    renderScreen();
    fireEvent.click(screen.getByText(/Other Panes/));
    // Should show command name filter cards (NameCard) and pane cards (PaneCard)
    expect(screen.getAllByText("bash").length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText("vim").length).toBeGreaterThanOrEqual(1);
  });

  it("shows empty state when only other panes exist (no agents) but panes are present", () => {
    agentsOverride = [];
    otherPanesOverride = mockOtherPanes;
    renderScreen();
    // Should NOT show empty state since there are panes
    expect(screen.queryByText(/no tmux panes detected/i)).toBeNull();
    // Should show the segmented toggle
    expect(screen.getByText(/Other Panes/)).toBeDefined();
  });

  it("renders History tab and shows command history entries", () => {
    agentsOverride = mockAgents;
    commandHistoryOverride = [
      { agentName: "claude", launchCmd: "claude", lastSeen: "2026-06-15T10:00:00Z", serverId: "s1", serverLabel: "local" },
      { agentName: "qodercli", launchCmd: "qodercli --permission-mode=bypass_permissions", lastSeen: "2026-06-15T09:00:00Z", serverId: "s1", serverLabel: "local" },
    ];
    renderScreen();
    expect(screen.getByText(/History \(2\)/)).toBeDefined();
    fireEvent.click(screen.getByText(/History/));
    // agentName labels appear in history cards
    expect(screen.getAllByText("claude").length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText("qodercli").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText("qodercli --permission-mode=bypass_permissions")).toBeDefined();
  });

  it("renders Play icon in history cards for running commands", () => {
    agentsOverride = mockAgents;
    commandHistoryOverride = [
      { agentName: "claude", launchCmd: "claude", lastSeen: "2026-06-15T10:00:00Z", serverId: "s1", serverLabel: "local" },
    ];
    renderScreen();
    fireEvent.click(screen.getByText(/History/));
    const playIcons = document.querySelectorAll('[data-icon="Play"]');
    expect(playIcons.length).toBeGreaterThanOrEqual(1);
  });

  it("shows empty message when no command history exists", () => {
    agentsOverride = mockAgents;
    commandHistoryOverride = [];
    renderScreen();
    fireEvent.click(screen.getByText(/History/));
    expect(screen.getByText(/No command history yet/)).toBeDefined();
  });

  it("shows busy activity indicator for active agents", () => {
    agentsOverride = [
      { ...mockAgents[0], activity: "busy" },
    ];
    renderScreen();
    expect(screen.getByText("busy")).toBeDefined();
    expect(screen.queryByText("idle")).toBeNull();
  });

  it("shows idle activity indicator for idle agents", () => {
    agentsOverride = [
      { ...mockAgents[0], activity: "idle" },
    ];
    renderScreen();
    expect(screen.getByText("idle")).toBeDefined();
    expect(screen.queryByText("busy")).toBeNull();
  });

  it("shows no activity indicator when activity is unknown", () => {
    agentsOverride = [
      { ...mockAgents[0], activity: "" },
    ];
    renderScreen();
    expect(screen.queryByText("busy")).toBeNull();
    expect(screen.queryByText("idle")).toBeNull();
  });

  it("shows no activity indicator for exited agents", () => {
    agentsOverride = [
      { ...mockAgents[0], status: "exited", activity: "busy" },
    ];
    renderScreen();
    expect(screen.queryByText("busy")).toBeNull();
    expect(screen.getByText("exited")).toBeDefined();
  });

  it("shows error message with action buttons when error is present", () => {
    errorOverride = "no server running on /tmp/tmux-501/default";
    renderScreen();
    expect(screen.getByText("no server running on /tmp/tmux-501/default")).toBeDefined();
    expect(screen.getByText("New tmux")).toBeDefined();
    expect(screen.getByText("Refresh")).toBeDefined();
    fireEvent.click(screen.getByText("Refresh"));
    expect(mockRefreshAll).toHaveBeenCalled();
  });

  it("disables close on cached panes of a disconnected host while other hosts remain online", () => {
    configured = [hosts[0]];
    agentsOverride = [{ ...mockAgents[0], serverId: "s2", serverLabel: "remote" }];
    renderScreen();
    fireEvent.click(screen.getByLabelText("Close session"));
    expect(mockConfirmDialog).not.toHaveBeenCalled();
  });

  it("kills a session on the host that owns it, not the first connected host", async () => {
    agentsOverride = [{ ...mockAgents[0], serverId: "s2", serverLabel: "remote" }];
    mockConfirmDialog.mockResolvedValueOnce(true);
    renderScreen();
    fireEvent.click(screen.getByLabelText("Close session"));
    await waitFor(() => {
      expect(mockKillSession).toHaveBeenCalledWith(expect.objectContaining({
        serverId: "s2", sessionName: "dev", paneId: expect.any(String), panePid: expect.any(Number),
      }));
    });
  });

  it("deletes a command-history entry on the host that owns it", async () => {
    agentsOverride = mockAgents;
    commandHistoryOverride = [
      { agentName: "claude", launchCmd: "claude", lastSeen: "2026-06-15T10:00:00Z", serverId: "s2", serverLabel: "remote" },
    ];
    mockConfirmDialog.mockResolvedValueOnce(true);
    renderScreen();
    fireEvent.click(screen.getByText(/History/));
    fireEvent.click(screen.getByLabelText("Delete command"));
    await waitFor(() => {
      expect(mockDeleteCommand).toHaveBeenCalledWith("s2", "claude");
    });
  });

  it("runs a command-history entry on the host that owns it", async () => {
    agentsOverride = mockAgents;
    commandHistoryOverride = [
      { agentName: "claude", launchCmd: "claude --remote-work", lastSeen: "2026-06-15T10:00:00Z", serverId: "s2", serverLabel: "remote" },
    ];
    mockConfirmDialog.mockResolvedValueOnce(true);
    renderScreen();
    fireEvent.click(screen.getByText(/History/));
    fireEvent.click(screen.getByLabelText("Run command"));
    await waitFor(() => {
      expect(mockCreateSession).toHaveBeenCalledWith(
        "s2",
        expect.objectContaining({ command: "claude --remote-work" }),
      );
    });
  });

  it("keeps search and folder counts scoped to the selected tab", () => {
    agentsOverride = mockAgents;
    otherPanesOverride = [{ ...mockOtherPanes[0], workingDir: "/a" }, mockOtherPanes[1]];
    renderScreen();
    fireEvent.click(screen.getByLabelText("Filter by folder"));
    expect(screen.getByText("/a (1)")).toBeTruthy();
    expect(screen.queryByText("/code (1)")).toBeNull();
    fireEvent.click(screen.getByText("/a (1)"));
    expect(screen.queryByText("PID:200")).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: "Other Panes (2)" }));
    expect(screen.getByText("PID:500")).toBeTruthy();
    expect(statusQueries).toHaveBeenLastCalledWith([]);
    fireEvent.change(screen.getByLabelText("Search Other Panes"), { target: { value: "TOOLS" } });
    expect(screen.queryByText("PID:400")).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: "Agents (2)" }));
    expect(screen.queryByText("PID:200")).toBeNull();
    expect(statusQueries).toHaveBeenLastCalledWith([mockAgents[0]]);
    fireEvent.click(screen.getByLabelText("Clear filters"));
    expect(screen.getByText("PID:200")).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "Other Panes (2)" }));
    expect((screen.getByLabelText("Search Other Panes") as HTMLInputElement).value).toBe("TOOLS");
  });

  it("recovers from an empty search and opens the first populated tab", () => {
    otherPanesOverride = mockOtherPanes;
    renderScreen();
    expect(screen.getByRole("tab", { name: "Other Panes (2)" }).getAttribute("aria-selected")).toBe("true");
    fireEvent.change(screen.getByLabelText("Search Other Panes"), { target: { value: "absent" } });
    expect(screen.getByText("No matching panes")).toBeTruthy();
    fireEvent.click(screen.getByLabelText("Clear filters"));
    expect(screen.getByText("PID:400")).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "Agents (0)" }));
    expect(screen.getByText("No agents detected")).toBeTruthy();
  });

  it("can inspect and copy saved launches without running them when scanning fails", async () => {
    errorOverride = "tmux server is not running";
    const cmd = "pi --review " + "long-argument ".repeat(10);
    commandHistoryOverride = [{ agentName: "pi", launchCmd: cmd, lastSeen: "2026-12-15T10:00:00Z", serverId: "s2", serverLabel: "remote" }];
    renderScreen();
    expect(screen.getByRole("tab", { name: "History (1)" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByText("remote")).toBeTruthy();
    fireEvent.click(screen.getByText(cmd.trim()));
    expect(screen.getByLabelText("Show less").getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(screen.getByLabelText("Copy command"));
    await waitFor(() => expect(copy).toHaveBeenCalledWith(cmd));
    expect(mockConfirmDialog).not.toHaveBeenCalled();
    expect(mockCreateSession).not.toHaveBeenCalled();
    fireEvent.click(screen.getByLabelText("Run command"));
    expect(mockConfirmDialog).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining("remote") }));
    expect(mockCreateSession).not.toHaveBeenCalled();
  });

  it("creates a shell in the scoped project even if its path includes %", async () => {
    projectDir = "/work/100%";
    renderScreen("s2");
    fireEvent.click(screen.getByText("New"));
    fireEvent.change(screen.getByPlaceholderText("session name"), { target: { value: "review" } });
    fireEvent.click(screen.getByText("Create"));
    await waitFor(() => expect(mockCreateSession).toHaveBeenCalledWith("s2", { name: "review", workingDir: projectDir }));
  });

  it("does not return to the old host when a history launch completes after switching", async () => {
    projectDir = "/a";
    commandHistoryOverride = [
      { agentName: "pi", launchCmd: "pi", lastSeen: "2026-10-01T00:00:00Z", serverId: "s1", serverLabel: "local" },
    ];
    const launch = Promise.withResolvers<string>();
    mockConfirmDialog.mockResolvedValueOnce(true);
    mockCreateSession.mockReturnValueOnce(launch.promise);
    const view = renderScreen("s1");
    fireEvent.click(screen.getByText(/History/));
    fireEvent.click(screen.getByLabelText("Run command"));
    await waitFor(() => expect(mockCreateSession).toHaveBeenCalled());
    fireEvent.click(screen.getByTestId("header-host-switcher"));
    fireEvent.click(screen.getByText("remote"));
    view.unmount();

    await act(async () => launch.resolve("pi"));
    expect(replace).toHaveBeenCalledExactlyOnceWith("/h/s2/tmux-dashboard");
  });

  it("keeps history host-wide and clears a project scope after a confirmed launch", async () => {
    projectDir = "/a";
    commandHistoryOverride = [{ agentName: "pi", launchCmd: "pi", lastSeen: "2026-10-01T00:00:00Z", serverId: "s1", serverLabel: "local" }];
    mockConfirmDialog.mockResolvedValueOnce(true);
    renderScreen("s1");
    fireEvent.click(screen.getByText(/History/));
    fireEvent.click(screen.getByLabelText("Run command"));
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/h/s1/tmux-dashboard"));
    expect(mockCreateSession.mock.calls[0][1].workingDir).toBeUndefined();
  });

  it("offers reconnection instead of an indefinite scan when the host is offline", () => {
    online = false;
    isInitialLoadOverride = true;
    renderScreen("s1");
    expect(screen.queryByText(/Scanning/)).toBeNull();
    fireEvent.click(screen.getByText("Retry"));
    expect(mockRetry).toHaveBeenCalledWith("s1");
  });

  it("does not redirect a new session if the selected host disappears", () => {
    const view = renderScreen();
    fireEvent.click(screen.getByText("New"));
    fireEvent.click(screen.getByText("remote"));
    fireEvent.change(screen.getByPlaceholderText("session name"), { target: { value: "review" } });
    configured = [hosts[0]];
    view.rerender(<TmuxDashboardScreen />);
    fireEvent.click(screen.getByText("Create"));
    expect(mockCreateSession).not.toHaveBeenCalled();
  });

  it("stops asking for status lines after leaving the dashboard", () => {
    agentsOverride = mockAgents;
    focused = false;
    renderScreen();
    expect(statusQueries).toHaveBeenLastCalledWith([]);
  });
});
