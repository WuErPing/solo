/**
 * @vitest-environment jsdom
 */
import React from "react";
import { useTmuxRecoveryStore } from "@/stores/tmux-recovery-store";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { mockSendKeys, mockRefetch, mockLoadMoreHistory, mockSetAutoRefresh, mockTheme } = vi.hoisted(() => ({
  mockSendKeys: vi.fn(() => Promise.resolve({})),
  mockRefetch: vi.fn(),
  mockLoadMoreHistory: vi.fn(),
  mockSetAutoRefresh: vi.fn(),
  mockTheme: {
    colors: {
      background: "#000",
      foreground: "#fff",
      foregroundMuted: "#888",
      surface0: "#111",
      surface1: "#222",
      primary: "#0af",
      border: "#333",
      destructive: "#f00",
      terminal: { background: "#000", foreground: "#fff" },
    },
  },
}));

vi.mock("react-native-gesture-handler", () => ({ Gesture: {}, GestureDetector: "div" }));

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
  const names = [
    "Check", "ArrowLeft", "EllipsisVertical", "RefreshCw", "Send", "Palette", "TextSelect",
    "Clock", "ChevronDown", "ChevronUp", "ArrowDownToLine", "MoreHorizontal", "Play",
  ];
  return Object.fromEntries(names.map((name) => [name, icon(name)]));
});

vi.mock("@/utils/confirm-dialog", () => ({ confirmDialog: vi.fn(async () => false) }));

vi.mock("expo-router", () => ({
  useFocusEffect: vi.fn(),
  router: { back: vi.fn(), push: vi.fn(), replace: vi.fn() },
}));

vi.mock("@/components/headers/back-header", () => ({
  BackHeader: ({ title, titleAccessory, onBack, rightContent }: { title?: string; titleAccessory?: React.ReactNode; onBack?: () => void; rightContent?: React.ReactNode }) =>
    React.createElement("div", { "data-testid": "back-header" },
      React.createElement("button", { onClick: onBack, "aria-label": "Back" }, "Back"),
      title, titleAccessory,
      rightContent ? React.createElement("div", { "data-testid": "header-right" }, rightContent) : null,
    ),
}));

vi.mock("@/components/ansi-text-line", () => ({
  AnsiTextLine: ({ segments, style, selectable }: { segments: { text: string }[]; style?: unknown; selectable?: boolean }) => {
    const flattenedStyle = Array.isArray(style) ? Object.assign({}, ...style) : style;
    return React.createElement("span", { style: flattenedStyle, "data-selectable": String(selectable ?? false) }, segments.map((s: { text: string }) => s.text).join(""));
  },
}));

vi.mock("@/utils/ansi-line-splitter", () => ({
  splitSegmentsByLine: (segments: { text: string }[]) =>
    segments.map((s) => [s]),
}));

vi.mock("@/components/ui/dropdown-menu", () => ({
  DropdownMenu: ({ children }: { children: React.ReactNode }) => React.createElement("div", null, children),
  DropdownMenuLabel: "div",
  DropdownMenuHint: "div",
  DropdownMenuContent: ({ children }: { children: React.ReactNode }) => React.createElement("div", null, children),
  DropdownMenuItem: ({
    children,
    onSelect,
    testID,
    selected,
    showSelectedCheck,
    leading,
  }: {
    children: React.ReactNode;
    onSelect?: () => void;
    testID?: string;
    selected?: boolean;
    showSelectedCheck?: boolean;
    leading?: React.ReactElement<{ style?: Record<string, unknown> }> | null;
  }) => {
    const leadingStyle = leading?.props?.style;
    return React.createElement(
      "button",
      {
        onClick: onSelect,
        "data-testid": testID,
        "data-selected": selected,
        "data-show-selected-check": showSelectedCheck,
        "data-leading-style": leadingStyle ? JSON.stringify(leadingStyle) : null,
      },
      leading, children,
    );
  },
  DropdownMenuSeparator: () => React.createElement("hr", null),
  DropdownMenuTrigger: ({ children }: { children: React.ReactNode }) => React.createElement("div", null, children),
}));

const { mockParseAnsi } = vi.hoisted(() => ({
  mockParseAnsi: vi.fn((input: string) => [{ text: input, style: {} }]),
}));

vi.mock("@/utils/ansi-parser", () => ({
  parseAnsi: (input: string) => mockParseAnsi(input),
}));

const { autoRefreshRef, contentRef, terminalThemeRef, gridHost } = vi.hoisted(() => ({
  gridHost: { current: false },
  autoRefreshRef: { current: true },
  contentRef: { current: "$ ls\nfile1.txt\nfile2.txt\n$ _" },
  terminalThemeRef: { current: "light" as string },
}));

vi.mock("@/hooks/use-tmux-capture-pane", () => ({
  useTmuxCapturePane: () => ({
    supportsGrid: gridHost.current,
    content: contentRef.current,
    isLoading: false,
    isLoadingMore: false,
    error: null,
    refetch: mockRefetch,
    scrollbackLines: 200,
    loadMoreHistory: mockLoadMoreHistory,
    hasMoreHistory: true,
    autoRefresh: autoRefreshRef.current,
    setAutoRefresh: mockSetAutoRefresh,
  }),
}));

vi.mock("@/hooks/use-settings", () => ({
  useAppSettings: () => ({
    settings: { theme: "dark", sendBehavior: "interrupt", terminalTheme: terminalThemeRef.current },
    isLoading: false,
    error: null,
    updateSettings: vi.fn(),
    resetSettings: vi.fn(),
  }),
}));

vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: () => ({
    tmuxSendKeys: mockSendKeys,
  }),
  getHostRuntimeStore: () => ({
    getClient: () => ({
      tmuxSendKeys: mockSendKeys,
      tmuxListAgents: async () => ({ agents: [mockAgent] }),
      getConnectionState: () => ({ status: "connected" }),
    }),
  }),
}));

const mockAgent = {
  serverId: "server1",
  paneId: "%0",
  agentName: "claude",
  sessionName: "dev",
  windowName: "main",
  paneIndex: 0,
  panePid: 1234,
  currentCmd: "claude",
  workingDir: "/home/user",
  serverLabel: "local",
};

const { agentRef, historyRef, seedRef } = vi.hoisted(() => ({
  agentRef: { current: null as typeof mockAgent | null },
  seedRef: { current: null as string | null },
  historyRef: {
    current: {
      commandHistory: [] as { agentName: string; launchCmd: string; lastSeen: string; serverId: string; serverLabel: string }[],
      inputHistory: [] as { text: string; count: number; lastUsed: string; serverId: string; serverLabel: string }[],
    },
  },
}));
agentRef.current = mockAgent;

vi.mock("@/hooks/use-tmux-agents", () => ({
  useAggregatedTmuxAgents: () => ({
    agents: [],
    otherPanes: [],
    commandHistory: historyRef.current.commandHistory,
    inputHistory: historyRef.current.inputHistory,
    isLoading: false,
    isInitialLoad: false,
    error: null,
    refreshAll: vi.fn(),
  }),
}));

vi.mock("@/stores/tmux-agent-store", () => ({
  useTmuxAgentStore: (selector: (s: {
    selectedAgent: typeof mockAgent | null;
    paneInputSeed: string | null;
    setPaneInputSeed: (value: string | null) => void;
  }) => unknown) => {
    const state = {
      selectedAgent: agentRef.current,
      paneInputSeed: seedRef.current,
      setPaneInputSeed: (value: string | null) => {
        seedRef.current = value;
      },
    };
    return selector ? selector(state) : state;
  },
}));

vi.mock("react-native-reanimated", () => ({
  default: {
    View: "div",
  },
  Easing: { bezier: () => () => 0 },
  useSharedValue: (value: unknown) => ({ value }),
  useAnimatedStyle: (factory: () => unknown) => factory(),
  withTiming: (value: unknown) => value,
}));

vi.mock("@/stores/tmux-keybar-store", () => ({
  useTmuxKeyBarStore: (selector: (s: { expanded: boolean; toggleExpanded: () => void }) => unknown) => {
    const state = { expanded: false, toggleExpanded: vi.fn() };
    return selector ? selector(state) : state;
  },
}));

import { router } from "expo-router";
import { TmuxPaneScreen } from "./tmux-pane-screen";

describe("TmuxPaneScreen", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    cleanup();
    useTmuxRecoveryStore.setState({ drafts: {} });
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.clearAllMocks();
    autoRefreshRef.current = true;
    gridHost.current = false;
    contentRef.current = "$ ls\nfile1.txt\nfile2.txt\n$ _";
    terminalThemeRef.current = "light";
    historyRef.current = { commandHistory: [], inputHistory: [] };
    seedRef.current = null;
    agentRef.current = mockAgent;
  });

  it("keeps the reader read-only if a grid host omits the cursor", () => {
    gridHost.current = true;
    render(<TmuxPaneScreen />);
    expect(screen.queryByRole("button", { name: "Send command" })).toBeNull();
    expect(screen.queryByTestId("tmux-continue-button")).toBeNull();
    fireEvent.click(screen.getByText(/Grid unavailable/));
    expect(mockRefetch).toHaveBeenCalledOnce();
  });

  it("labels controls, protects Clear and leaves IME confirmation local", async () => {
    render(<TmuxPaneScreen />);
    expect(screen.getByRole("button", { name: "Send command" })).toBeDefined();
    expect(screen.getByRole("button", { name: "Interrupt (Ctrl+C)" })).toBeDefined();
    const input = screen.getByPlaceholderText(/type a command/i);
    fireEvent.change(input, { target: { value: "中文" } });
    fireEvent.keyDown(input, { key: "Enter", keyCode: 229, isComposing: true });
    fireEvent.click(screen.getByTestId("tmux-cmd-clear"));
    const { confirmDialog } = await import("@/utils/confirm-dialog");
    expect(confirmDialog).toHaveBeenCalledOnce();
    expect(mockSendKeys).not.toHaveBeenCalled();
  });

  it("shows new output while reading history until the user jumps back", () => {
    const { rerender } = render(<TmuxPaneScreen />);
    const scroll = screen.getByTestId("tmux-pane-scroll");
    Object.defineProperty(scroll, "scrollHeight", { value: 1900 });
    Object.defineProperty(scroll, "offsetHeight", { value: 500 });
    fireEvent.scroll(scroll, { target: { scrollTop: 80 } });
    contentRef.current = "new line";
    rerender(<TmuxPaneScreen />);
    expect(screen.getByText("New output")).toBeDefined();
    expect(screen.getByText((text) => text.includes("$ ls"))).toBeDefined();
    expect(screen.queryByText("new line")).toBeNull();
    fireEvent.click(screen.getByTestId("tmux-scroll-to-bottom"));
    expect(screen.queryByText("New output")).toBeNull();
    expect(screen.getByText("new line")).toBeDefined();
    expect(screen.queryByTestId("tmux-scroll-to-bottom")).toBeNull();
  });

  it("gives a long session its own single line separate from Auto", () => {
    const sessionName = "qodercli-1798224180931";
    agentRef.current = { ...mockAgent, sessionName, windowName: "qodercli-1.2.0" };
    render(<TmuxPaneScreen />);
    const name = screen.getByTestId("tmux-pane-session");
    expect(name.textContent).toBe(sessionName);
    expect(name.style.whiteSpace).not.toBe("normal");
    expect(screen.getByTestId("header-right").contains(name)).toBe(false);
    expect(screen.getByTestId("back-header").textContent).toContain("%0");
  });

  it("returns to live output when scrolling back down without an extra tap", () => {
    const { rerender } = render(<TmuxPaneScreen />);
    const scroll = screen.getByTestId("tmux-pane-scroll");
    Object.defineProperty(scroll, "scrollHeight", { value: 1900 });
    Object.defineProperty(scroll, "offsetHeight", { value: 500 });
    fireEvent.scroll(scroll, { target: { scrollTop: 100 } });
    contentRef.current = "fresh";
    rerender(<TmuxPaneScreen />);
    act(() => vi.advanceTimersByTime(100));
    fireEvent.scroll(scroll, { target: { scrollTop: 1400 } });
    expect(screen.queryByTestId("tmux-scroll-to-bottom")).toBeNull();
    expect(screen.getByText("fresh")).toBeDefined();
  });

  it("opens the reader without a command keyboard and provides direct selection and return", () => {
    render(<TmuxPaneScreen reader />);
    expect(screen.queryByTestId("tmux-key-Enter")).toBeNull();
    fireEvent.click(screen.getByTestId("tmux-reader-select"));
    expect(screen.getByText("Long press text to copy")).toBeDefined();
    fireEvent.click(screen.getByTestId("tmux-reader-return"));
    expect(router.replace).toHaveBeenCalledWith("/tmux-pane-xterm");
  });

  it("renders pane content text", () => {
    render(<TmuxPaneScreen />);
    expect(screen.getByText((text) => text.includes("$ ls"))).toBeDefined();
  });

  it("renders a back button", () => {
    render(<TmuxPaneScreen />);
    expect(screen.getByRole("button", { name: /back/i })).toBeDefined();
  });

  it("shows empty state when no agent is selected", () => {
    agentRef.current = null;
    render(<TmuxPaneScreen />);
    expect(screen.getByText(/no agent selected/i)).toBeDefined();
    agentRef.current = mockAgent;
  });

  it("leaves the last line clear at the bottom and keeps Home in expanded keys", () => {
    render(<TmuxPaneScreen />);
    expect(screen.queryByTestId("tmux-scroll-to-bottom")).toBeNull();
    fireEvent.click(screen.getByTestId("tmux-expand-toggle"));
    expect(screen.getByText("Home")).toBeDefined();
  });

  it("Home key sends Home tmux key", async () => {
    render(<TmuxPaneScreen />);
    fireEvent.click(screen.getByTestId("tmux-expand-toggle"));
    fireEvent.click(screen.getByText("Home"));
    await vi.waitFor(() => expect(mockSendKeys).toHaveBeenCalledWith("%0", "Home", false));
  });

  it("scroll-to-bottom button scrolls view instead of sending a tmux key", () => {
    render(<TmuxPaneScreen />);
    const scroll = screen.getByTestId("tmux-pane-scroll");
    Object.defineProperty(scroll, "scrollHeight", { value: 1900 });
    Object.defineProperty(scroll, "offsetHeight", { value: 500 });
    fireEvent.scroll(scroll, { target: { scrollTop: 120 } });
    fireEvent.click(screen.getByTestId("tmux-scroll-to-bottom"));
    expect(mockSendKeys).not.toHaveBeenCalled();
  });

  it("refetches pane content after sending a command key", async () => {
    render(<TmuxPaneScreen />);
    fireEvent.click(screen.getByText("Enter"));
    await vi.waitFor(() => {
      expect(mockRefetch).toHaveBeenCalled();
    });
  });

  it("keeps rejected commands and shows daemon errors", async () => {
    mockSendKeys.mockResolvedValueOnce({ error: "cannot find pane" });
    render(<TmuxPaneScreen />);
    const input = screen.getByPlaceholderText(/type a command/i) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "deploy" } });
    fireEvent.click(screen.getByTestId("send-button"));
    await vi.waitFor(() => expect(screen.getByText(/cannot find pane/i)).toBeDefined());
    expect(input.value).toBe("deploy");
    expect(mockRefetch).not.toHaveBeenCalled();
  });

  it("does not replay a command after losing the receipt", async () => {
    mockSendKeys.mockRejectedValueOnce(new Error("disposed"));
    render(<TmuxPaneScreen />);
    const input = screen.getByPlaceholderText(/type a command/i) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "deploy" } });
    fireEvent.click(screen.getByTestId("send-button"));
    await vi.waitFor(() => expect(screen.getByText(/delivery unknown/i)).toBeDefined());
    fireEvent.click(screen.getByTestId("send-button"));
    expect(mockSendKeys).toHaveBeenCalledTimes(1);
    expect(input.value).toBe("deploy");
  });

  it("sends only once and keeps edits made while awaiting a receipt", async () => {
    let resolve!: (value: object) => void;
    mockSendKeys.mockReturnValueOnce(new Promise((done) => { resolve = done; }));
    render(<TmuxPaneScreen />);
    const input = screen.getByPlaceholderText(/type a command/i) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "one" } });
    const button = screen.getByTestId("send-button");
    fireEvent.click(button);
    fireEvent.click(button);
    fireEvent.change(input, { target: { value: "two" } });
    resolve({});
    await vi.waitFor(() => expect(mockRefetch).toHaveBeenCalled());
    expect(mockSendKeys).toHaveBeenCalledTimes(1);
    expect(input.value).toBe("two");
  });

  it("isolates drafts and rejects a recycled pane id before sending", async () => {
    const { unmount } = render(<TmuxPaneScreen />);
    fireEvent.change(screen.getByPlaceholderText(/type a command/i), { target: { value: "secret" } });
    unmount();
    agentRef.current = { ...mockAgent, panePid: 1235 };
    const second = render(<TmuxPaneScreen />);
    const input = screen.getByPlaceholderText(/type a command/i) as HTMLInputElement;
    expect(input.value).toBe("");
    fireEvent.change(input, { target: { value: "deploy" } });
    fireEvent.click(screen.getByTestId("send-button"));
    await vi.waitFor(() => expect(screen.getByText(/pane changed/i)).toBeDefined());
    expect(mockSendKeys).not.toHaveBeenCalled();
    second.unmount();
    agentRef.current = mockAgent;
    render(<TmuxPaneScreen />);
    expect((screen.getByPlaceholderText(/type a command/i) as HTMLInputElement).value).toBe("secret");
  });

  it("refetches pane content after sending text input", async () => {
    render(<TmuxPaneScreen />);
    const input = screen.getByPlaceholderText(/type a command/i);
    fireEvent.change(input, { target: { value: "hello" } });
    fireEvent.click(screen.getByTestId("send-button"));
    await vi.waitFor(() => {
      expect(mockRefetch).toHaveBeenCalled();
    });
  });

  it("sends 'continue' prompt when continue button is pressed", async () => {
    render(<TmuxPaneScreen />);
    fireEvent.click(screen.getByTestId("tmux-continue-button"));
    await vi.waitFor(() => expect(mockSendKeys).toHaveBeenCalledWith("%0", "continue", true));
    await vi.waitFor(() => {
      expect(mockRefetch).toHaveBeenCalled();
    });
  });

  it("shows frequent inputs with count badges in the history dropdown", () => {
    historyRef.current.inputHistory = [
      { text: "continue", count: 5, lastUsed: "2026-08-10T00:00:00Z", serverId: "server1", serverLabel: "local" },
      { text: "fix lint", count: 2, lastUsed: "2026-08-09T00:00:00Z", serverId: "server1", serverLabel: "local" },
    ];
    render(<TmuxPaneScreen />);
    fireEvent.click(screen.getByTestId("history-key-button"));
    expect(screen.getByTestId("history-input-continue")).toBeDefined();
    expect(screen.getByTestId("history-input-fix lint")).toBeDefined();
    expect(screen.getByText("5×")).toBeDefined();
    expect(screen.getByText("2×")).toBeDefined();
  });

  it("fills the input box when a frequent input entry is clicked", () => {
    historyRef.current.inputHistory = [
      { text: "continue", count: 5, lastUsed: "2026-08-10T00:00:00Z", serverId: "server1", serverLabel: "local" },
    ];
    render(<TmuxPaneScreen />);
    fireEvent.click(screen.getByTestId("history-key-button"));
    fireEvent.click(screen.getByTestId("history-input-continue"));
    const input = screen.getByPlaceholderText(/type a command/i) as HTMLInputElement;
    expect(input.value).toBe("continue");
  });

  it("keeps input and actions in place during a pending and delivered command", async () => {
    let resolve!: (value: object) => void;
    mockSendKeys.mockReturnValueOnce(new Promise((done) => { resolve = done; }));
    render(<TmuxPaneScreen />);
    const row = screen.getByTestId("tmux-composer");
    fireEvent.change(screen.getByPlaceholderText(/type a command/i), { target: { value: "explain" } });
    fireEvent.click(screen.getByTestId("send-button"));
    expect(row.contains(screen.getByTestId("tmux-delivery"))).toBe(true);
    expect(screen.getByTestId("tmux-delivery").getAttribute("aria-label")).toBe("Sending");
    resolve({});
    await vi.waitFor(() => expect(screen.getByTestId("tmux-delivery").getAttribute("aria-label")).toBe("Delivered to tmux"));
    expect(row.contains(screen.getByTestId("tmux-delivery"))).toBe(true);
  });

  it("offers Qoder commands without discarding the current draft or sending anything", () => {
    agentRef.current = { ...mockAgent, agentName: "qodercli" };
    render(<TmuxPaneScreen />);
    const input = screen.getByPlaceholderText(/type a command/i) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "my task" } });
    fireEvent.click(screen.getByTestId("tmux-slash-menu"));
    expect(input.value).toBe("my task");
    fireEvent.click(screen.getByTestId("slash-command-verify"));
    expect(input.value).toBe("/verify my task");
    expect(mockSendKeys).not.toHaveBeenCalled();
  });

  it("prefills the input with the pane input seed and consumes it", () => {
    seedRef.current = "docs/guide.md";
    render(<TmuxPaneScreen />);
    const input = screen.getByPlaceholderText(/type a command/i) as HTMLInputElement;
    expect(input.value).toBe("docs/guide.md");
    expect(seedRef.current).toBeNull();
  });

  it("leaves the input empty when no seed is present", () => {
    render(<TmuxPaneScreen />);
    const input = screen.getByPlaceholderText(/type a command/i) as HTMLInputElement;
    expect(input.value).toBe("");
  });

  it("loads this host’s history on demand and shows an empty state", () => {
    render(<TmuxPaneScreen />);
    expect(screen.queryByText("No history on this host")).toBeNull();
    fireEvent.click(screen.getByTestId("history-key-button"));
    expect(screen.getByText("No history on this host")).toBeDefined();
  });

  it("triggers loadMoreHistory when scrolling near top", () => {
    render(<TmuxPaneScreen />);

    const scrollView = screen.getByTestId("tmux-pane-scroll");
    Object.defineProperty(scrollView, "scrollHeight", { value: 2000 });
    Object.defineProperty(scrollView, "offsetHeight", { value: 500 });
    fireEvent.scroll(scrollView, { target: { scrollTop: 5 } });

    expect(mockLoadMoreHistory).toHaveBeenCalledTimes(1);
  });

  it("turns off automatic refresh from the header", () => {
    render(<TmuxPaneScreen />);
    const toggle = screen.getByText("Auto");
    expect(screen.getByTestId("header-right").contains(toggle)).toBe(true);
    fireEvent.click(toggle);
    expect(mockSetAutoRefresh).toHaveBeenCalledWith(false);
  });

  it("does not show manual refresh button when auto refresh is on", () => {
    autoRefreshRef.current = true;
    render(<TmuxPaneScreen />);
    expect(screen.queryByText("Refresh")).toBeNull();
  });

  it("calls refetch when clicking the manual refresh button", () => {
    autoRefreshRef.current = false;
    render(<TmuxPaneScreen />);
    fireEvent.click(screen.getByText("Refresh"));
    expect(mockRefetch).toHaveBeenCalled();
  });

  it("parses only when the captured output changes", () => {
    const { rerender } = render(<TmuxPaneScreen />);
    rerender(<TmuxPaneScreen />);
    rerender(<TmuxPaneScreen />);
    expect(mockParseAnsi).toHaveBeenCalledTimes(1);
    contentRef.current = "$ pwd\n/home\n$ _";
    rerender(<TmuxPaneScreen />);
    expect(mockParseAnsi).toHaveBeenCalledTimes(2);
  });

  describe("select mode", () => {
    function getSelectableAttr(): string | null {
      const el = screen.getByTestId("tmux-pane-scroll").querySelector("[data-selectable]");
      return el?.getAttribute("data-selectable") ?? null;
    }

    it("renders a Select toggle button in the header", () => {
      render(<TmuxPaneScreen />);
      const selectButton = screen.getByTestId("tmux-select-button");
      expect(selectButton.querySelector('[data-icon="TextSelect"]')).not.toBeNull();
    });

    it("names the selection action and exposes Done while selecting", () => {
      render(<TmuxPaneScreen />);
      const selectButton = screen.getByTestId("tmux-select-button");
      expect(selectButton.textContent).toBe("Select text");
      fireEvent.click(selectButton);
      fireEvent.click(screen.getByText("Done"));
      expect(getSelectableAttr()).toBe("false");
    });

    it("select mode is off by default — AnsiTextContent is not selectable", () => {
      render(<TmuxPaneScreen />);
      expect(getSelectableAttr()).toBe("false");
    });

    it("toggling select ON makes AnsiTextContent selectable and pauses autoRefresh", () => {
      render(<TmuxPaneScreen />);
      fireEvent.click(screen.getByTestId("tmux-select-button"));
      expect(getSelectableAttr()).toBe("true");
      expect(mockSetAutoRefresh).toHaveBeenCalledWith(false);
    });

    it("toggling select OFF makes AnsiTextContent not selectable and restores autoRefresh", () => {
      render(<TmuxPaneScreen />);
      fireEvent.click(screen.getByTestId("tmux-select-button"));
      mockSetAutoRefresh.mockClear();
      fireEvent.click(screen.getByTestId("tmux-select-button"));
      expect(getSelectableAttr()).toBe("false");
      expect(mockSetAutoRefresh).toHaveBeenCalledWith(true);
    });

    it("exiting select mode restores autoRefresh=false when it was off before", () => {
      autoRefreshRef.current = false;
      render(<TmuxPaneScreen />);
      fireEvent.click(screen.getByTestId("tmux-select-button"));
      mockSetAutoRefresh.mockClear();
      fireEvent.click(screen.getByTestId("tmux-select-button"));
      expect(mockSetAutoRefresh).toHaveBeenCalledWith(false);
    });

    it("scroll events do not trigger loadMoreHistory in select mode", () => {
      render(<TmuxPaneScreen />);
      fireEvent.click(screen.getByTestId("tmux-select-button"));
      const scrollView = screen.getByTestId("tmux-pane-scroll");
      Object.defineProperty(scrollView, "scrollHeight", { value: 2000 });
      Object.defineProperty(scrollView, "offsetHeight", { value: 500 });
      fireEvent.scroll(scrollView, { target: { scrollTop: 5 } });
      expect(mockLoadMoreHistory).not.toHaveBeenCalled();
    });

    it("scroll events trigger loadMoreHistory when not in select mode", () => {
      render(<TmuxPaneScreen />);
      const scrollView = screen.getByTestId("tmux-pane-scroll");
      Object.defineProperty(scrollView, "scrollHeight", { value: 2000 });
      Object.defineProperty(scrollView, "offsetHeight", { value: 500 });
      fireEvent.scroll(scrollView, { target: { scrollTop: 5 } });
      expect(mockLoadMoreHistory).toHaveBeenCalledTimes(1);
    });
  });

  describe("input panel hide toggle", () => {
    it("renders a hide input panel button in the header", () => {
      render(<TmuxPaneScreen />);
      const hideButton = screen.getByTestId("tmux-hide-input-button");
      expect(hideButton.querySelector('[data-icon="ChevronDown"]')).not.toBeNull();
    });

    it("names the hide action and provides an explicit way to restore the keyboard", () => {
      render(<TmuxPaneScreen />);
      const hideButton = screen.getByTestId("tmux-hide-input-button");
      expect(hideButton.textContent).toBe("Hide input");
      fireEvent.click(hideButton);
      expect(screen.getByTestId("tmux-show-input-button").textContent).toBe("Show input");
    });

    it("hides the input panel when the hide button is pressed", () => {
      render(<TmuxPaneScreen />);
      expect(screen.getByPlaceholderText(/type a command/i)).toBeDefined();
      fireEvent.click(screen.getByTestId("tmux-hide-input-button"));
      expect(screen.queryByPlaceholderText(/type a command/i)).toBeNull();
    });

    it("shows the input panel when the show action is pressed", () => {
      render(<TmuxPaneScreen />);
      fireEvent.click(screen.getByTestId("tmux-hide-input-button"));
      expect(screen.queryByPlaceholderText(/type a command/i)).toBeNull();
      fireEvent.click(screen.getByTestId("tmux-show-input-button"));
      expect(screen.getByPlaceholderText(/type a command/i)).toBeDefined();
    });
  });

  describe("slash commands", () => {
    it("shows dropdown when typing / in input for a known agent", () => {
      render(<TmuxPaneScreen />);
      const input = screen.getByPlaceholderText(/type a command/i);
      fireEvent.change(input, { target: { value: "/" } });
      expect(screen.getByText("/compact")).toBeDefined();
      expect(screen.getByText("/help")).toBeDefined();
      expect(screen.getByText("/clear")).toBeDefined();
    });

    it("filters commands when typing more characters", () => {
      render(<TmuxPaneScreen />);
      const input = screen.getByPlaceholderText(/type a command/i);
      fireEvent.change(input, { target: { value: "/co" } });
      expect(screen.getByText("/compact")).toBeDefined();
      expect(screen.getByText("/config")).toBeDefined();
      expect(screen.getByText("/cost")).toBeDefined();
      expect(screen.queryByText("/help")).toBeNull();
    });

    it("selecting a command fills the input with command and space", () => {
      render(<TmuxPaneScreen />);
      const input = screen.getByPlaceholderText(/type a command/i);
      fireEvent.change(input, { target: { value: "/" } });
      fireEvent.click(screen.getByTestId("slash-command-help"));
      expect((input as HTMLInputElement).value).toBe("/help ");
    });

    it("dropdown disappears when input is cleared", () => {
      render(<TmuxPaneScreen />);
      const input = screen.getByPlaceholderText(/type a command/i);
      fireEvent.change(input, { target: { value: "/" } });
      expect(screen.getByText("/compact")).toBeDefined();
      fireEvent.change(input, { target: { value: "" } });
      expect(screen.queryByText("/compact")).toBeNull();
    });

    it("no dropdown for unknown agent", () => {
      agentRef.current = { ...mockAgent, agentName: "unknown" };
      render(<TmuxPaneScreen />);
      const input = screen.getByPlaceholderText(/type a command/i);
      fireEvent.change(input, { target: { value: "/" } });
      expect(screen.queryByText("/compact")).toBeNull();
      agentRef.current = mockAgent;
    });

    it("slash-menu key button seeds input with / to open the dropdown", () => {
      render(<TmuxPaneScreen />);
      fireEvent.click(screen.getByTestId("tmux-slash-menu"));
      const input = screen.getByPlaceholderText(/type a command/i);
      expect((input as HTMLInputElement).value).toBe("/");
      expect(screen.getByText("/compact")).toBeDefined();
      expect(mockSendKeys).not.toHaveBeenCalled();
    });
  });

  describe("terminal theme", () => {
    it("shows Bash option in theme picker", () => {
      render(<TmuxPaneScreen />);
      expect(screen.getByText("Bash")).toBeDefined();
    });

    it("shows System, Dark, and Light options in theme picker", () => {
      render(<TmuxPaneScreen />);
      expect(screen.getByText("System")).toBeDefined();
      expect(screen.getByText("Dark")).toBeDefined();
      expect(screen.getByText("Light")).toBeDefined();
    });

    it("marks exactly one theme item as selected (radio-button exclusivity)", () => {
      render(<TmuxPaneScreen />);
      const items = screen.getAllByRole("button").filter(
        (el) => el.getAttribute("data-selected") !== null,
      );
      expect(items).toHaveLength(4);
      const selectedItems = items.filter(
        (el) => el.getAttribute("data-selected") === "true",
      );
      expect(selectedItems).toHaveLength(1);
    });

    it("selects the Light item by default (radio default matches default scheme)", () => {
      render(<TmuxPaneScreen />);
      const items = screen.getAllByRole("button").filter(
        (el) => el.getAttribute("data-selected") === "true",
      );
      expect(items).toHaveLength(1);
      expect(items[0]!.textContent).toBe("Light");
    });

    it("uses showSelectedCheck on every theme item so only the trailing slot indicates selection", () => {
      render(<TmuxPaneScreen />);
      const items = screen.getAllByRole("button").filter(
        (el) => el.getAttribute("data-show-selected-check") !== null,
      );
      expect(items).toHaveLength(4);
      for (const item of items) {
        expect(item.getAttribute("data-show-selected-check")).toBe("true");
      }
    });

    it("uses the Bash palette foreground for content text instead of the app theme foreground", () => {
      terminalThemeRef.current = "bash";
      render(<TmuxPaneScreen />);
      const content = screen.getByText((text) => text.includes("$ ls"));
      expect(content).toBeDefined();
      expect((content as HTMLElement).getAttribute("style")).toContain("color: rgb(192, 192, 192)");
    });
  });
});
