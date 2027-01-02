/**
 * @vitest-environment jsdom
 */
import React from "react";
import { Dimensions } from "react-native";
import { TmuxPaneVerified } from "@/contexts/tmux-pane-verified";
import { useTmuxRecoveryStore } from "@/stores/tmux-recovery-store";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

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
      surface2: "#333",
      primary: "#0af",
      border: "#333",
      destructive: "#f00",
      terminal: {
        background: "#000",
        foreground: "#fff",
        cursor: "#fff",
        cursorAccent: "#000",
        selectionBackground: "#fff",
        selectionForeground: "#000",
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
  return {
    Send: icon("Send"),
    ChevronDown: icon("ChevronDown"),
    ChevronUp: icon("ChevronUp"),
    ArrowDownToLine: icon("ArrowDownToLine"),
    MoreHorizontal: icon("MoreHorizontal"),
    Play: icon("Play"),
    BookOpen: icon("BookOpen"),
    ChevronLeft: icon("ChevronLeft"),
    ChevronsUp: icon("ChevronsUp"),
    History: icon("History"),
    Keyboard: icon("Keyboard"),
    KeyboardOff: icon("KeyboardOff"),
    Pause: icon("Pause"),
    RefreshCw: icon("RefreshCw"),
    Slash: icon("Slash"),
    SlidersHorizontal: icon("SlidersHorizontal"),
    Sparkles: icon("Sparkles"),
    SquarePen: icon("SquarePen"),
    SquareTerminal: icon("SquareTerminal"),
    Wrench: icon("Wrench"),
  };
});

vi.mock("expo-router", () => ({
  useFocusEffect: vi.fn(),
  router: {
    back: vi.fn(),
    push: vi.fn(),
  },
}));

vi.mock("@/components/headers/back-header", () => ({
  BackHeader: ({ title, onBack, rightContent }: { title: string; onBack?: () => void; rightContent?: React.ReactNode }) =>
    React.createElement("div", { "data-testid": "back-header" },
      React.createElement("button", { onClick: onBack, "aria-label": "Back" }, "Back"),
      title,
      rightContent ? React.createElement("div", { "data-testid": "header-right" }, rightContent) : null,
    ),
}));

const { contentRef, autoRefreshRef, paneColsRef, hookArgsRef, mockEmulatorHandle, emulatorPropsRef } = vi.hoisted(() => ({
  contentRef: { current: "$ ls\nfile1.txt\n$ _" },
  autoRefreshRef: { current: true },
  paneColsRef: { current: null as number | null },
  hookArgsRef: { current: { cols: undefined as number | undefined } },
  mockEmulatorHandle: {
    requestFocus: vi.fn(async () => {}),
    writeOutput: vi.fn(),
    render: vi.fn(),
    clear: vi.fn(),
  },
  emulatorPropsRef: {
    current: {
      streamKey: undefined as string | undefined,
      forceCols: undefined as number | undefined,
      fitToWidth: false,
      allowHorizontalScroll: false,
      dom: undefined as
        | {
            scrollEnabled?: boolean;
            style?: { width?: number | string; height?: string };
          }
        | undefined,
    },
  },
}));

const liveState = vi.hoisted(() => ({ active: false, password: false, unavailable: false, codex: false, error: null as string | null }));
// React Query preserves the cursor reference until metadata actually changes.
const liveCursor = vi.hoisted(() => ({
  visible: true, panePid: 1234, x: 0, y: 0, rows: 1, program: "claude",
  alternate: false, codexPaging: false, inMode: false, blocked: false,
}));
vi.mock("@/hooks/use-tmux-capture-pane", () => ({
  useTmuxCapturePane: (
    _serverId: string,
    _paneId: string,
    _enabled: boolean,
    cols?: number,
  ) => {
    hookArgsRef.current.cols = cols;
    return {
      content: liveState.password ? "Password:\n" : contentRef.current,
      supportsGrid: liveState.active,
      cursor: !liveState.active || liveState.unavailable ? undefined : liveState.codex
        ? { ...liveCursor, program: "codex", alternate: true, codexPaging: true } : liveCursor,
      isLoading: false,
      isLoadingMore: false,
      error: liveState.error,
      refetch: mockRefetch,
      scrollbackLines: 200,
      loadMoreHistory: mockLoadMoreHistory,
      hasMoreHistory: !liveState.codex,
      autoRefresh: autoRefreshRef.current,
      setAutoRefresh: mockSetAutoRefresh,
      paneCols: paneColsRef.current,
    };
  },
}));

const guarded = vi.hoisted(() => ({
  enabled: false, send: vi.fn(), pull: undefined as undefined | ((edge: "earlier" | "newer") => void), input: (_data: string) => {}, list: vi.fn(),
}));

vi.mock("@/utils/focus-terminal", () => ({ requestTerminalFocus: mockEmulatorHandle.requestFocus }));

vi.mock("@/components/terminal-emulator", () => ({
  default: function MockTerminalEmulator({
    onInput,
    onGridTap, onGridEdgePull,
    snapshotText,
    streamKey,
    forceCols,
    fitToWidth,
    allowHorizontalScroll,
    dom,
  }: {
    onInput: (data: string) => void;
    onGridTap?: () => void;
    onGridEdgePull?: typeof guarded.pull;
    snapshotText?: string;
    streamKey?: string;
    forceCols?: number;
    fitToWidth?: boolean;
    allowHorizontalScroll?: boolean;
    dom?: {
      scrollEnabled?: boolean;
      style?: { width?: number | string; height?: string };
    };
  }) {
    mockEmulatorHandle.render();
    guarded.input = onInput;
    guarded.pull = onGridEdgePull;
    emulatorPropsRef.current = {
      streamKey,
      forceCols,
      fitToWidth: fitToWidth ?? false,
      allowHorizontalScroll: allowHorizontalScroll ?? false,
      dom,
    };

    React.useEffect(() => {
      if (!snapshotText) return;
      // Mirrors the real component: a single in-place repaint write (no clear),
      // so the screen test does not assert a clear on snapshot updates.
      mockEmulatorHandle.writeOutput(snapshotText);
    }, [snapshotText]);

    return React.createElement("div", { "data-testid": "tmux-xterm-surface", onClick: onGridTap }, "xterm");
  },
}));

vi.mock("@/utils/to-xterm-theme", () => ({
  toXtermTheme: () => ({}),
}));

vi.mock("@/utils/tmux-rpc", () => ({
  withLiveTmuxClient: async (_serverId: string, fn: (client: unknown) => Promise<unknown>) => {
    if (guarded.enabled) return fn({
      getLastServerInfoMessage: () => ({ capabilities: { guardedTmuxInput: true, tmuxGrid: true } }),
      terminal: { tmuxSendInput: guarded.send },
      tmuxListAgents: guarded.list,
    });
    const client = { tmuxSendKeys: mockSendKeys, tmuxListAgents: async () => ({ agents: [mockAgent] }) };
    return fn(client);
  },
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

const { agentRef } = vi.hoisted(() => ({
  agentRef: { current: null as typeof mockAgent | null },
}));
agentRef.current = mockAgent;

vi.mock("@/stores/tmux-agent-store", () => ({
  useTmuxAgentStore: (selector: (s: { selectedAgent: typeof mockAgent | null }) => unknown) => {
    const state = { selectedAgent: agentRef.current };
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

import { TmuxPaneXtermScreen } from "./tmux-pane-xterm-screen";

describe("TmuxPaneXtermScreen", () => {
  afterEach(() => {
    liveState.error = null;
    liveState.active = false; liveState.password = false; liveState.unavailable = false; liveState.codex = false;
    guarded.enabled = false;
    cleanup();
    useTmuxRecoveryStore.setState({ drafts: {}, widths: {} });
    vi.clearAllMocks();
    contentRef.current = "$ ls\nfile1.txt\n$ _";
    autoRefreshRef.current = true;
    paneColsRef.current = null;
    hookArgsRef.current.cols = undefined;
    emulatorPropsRef.current = { streamKey: undefined, forceCols: undefined, fitToWidth: false, allowHorizontalScroll: false, dom: undefined };
  });

  it("keeps Compose available while offering a safe reconnect after a capture fails", () => {
    liveState.active = true;
    liveState.error = "Pane changed";
    paneColsRef.current = 64;
    const { rerender } = render(<TmuxPaneXtermScreen />);
    expect(screen.queryByText("Pane changed")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Compose" }));
    const input = screen.getByTestId("tmux-xterm-input");
    fireEvent.change(input, { target: { value: "review" } });
    const send = () => screen.getByRole("button", { name: "Send command" }) as HTMLButtonElement;
    expect(send().disabled).toBe(true);
    expect((screen.getByTestId("tmux-console-keys") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByText("Reconnect"));
    expect(mockRefetch).toHaveBeenCalledOnce();
    liveState.error = null;
    rerender(<TmuxPaneXtermScreen />);
    expect(screen.getByDisplayValue("review")).toBe(input);
    expect(send().disabled).toBe(false);
    expect(mockSendKeys).not.toHaveBeenCalled();
  });

  it("separates terminal keys from reading tools, with no input on panel changes", async () => {
    liveState.active = true;
    paneColsRef.current = 87;
    guarded.enabled = true;
    guarded.send.mockResolvedValue({ error: null });
    render(<TmuxPaneXtermScreen />);
    expect(screen.queryByTestId("tmux-xterm-key-Up")).toBeNull();
    fireEvent.click(screen.getByTestId("tmux-console-keys"));
    expect(screen.getAllByTestId("tmux-xterm-key-Up")).toHaveLength(1);
    expect(screen.getByText(/sent directly to the terminal/i)).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Terminal tools" }));
    expect(screen.queryByTestId("tmux-xterm-key-Up")).toBeNull();
    expect(screen.getByText("Input history")).toBeDefined();
    expect(screen.getByText("Read & copy")).toBeDefined();
    expect(screen.getByText("Load earlier output")).toBeDefined();
    fireEvent.click(screen.getByText("Pause refresh"));
    expect(mockSetAutoRefresh).toHaveBeenCalledWith(false);
    expect(guarded.send).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("tmux-console-keys"));
    fireEvent.click(screen.getByTestId("tmux-xterm-key-Up"));
    await vi.waitFor(() => expect(guarded.send).toHaveBeenCalledTimes(1));
    expect(guarded.send.mock.calls[0][0]).toMatchObject({ mode: "key", keys: "Up", sendEnter: false });
  });

  it("removes agent commands when the foreground returns to a shell", () => {
    liveState.active = true;
    paneColsRef.current = 87;
    const { rerender } = render(<TmuxPaneXtermScreen />);
    fireEvent.click(screen.getByTestId("tmux-console-tools"));
    expect(screen.getByText("Send continue")).toBeDefined();
    try {
      liveCursor.program = "bash";
      rerender(<TmuxPaneXtermScreen />);
      expect(screen.queryByText("Send continue")).toBeNull();
      expect(screen.queryByTestId("tmux-xterm-slash-menu")).toBeNull();
    } finally {
      liveCursor.program = "claude";
    }
  });

  it("keeps the terminal snapshot off the WebView bridge during native draft edits", () => {
    liveState.active = true;
    paneColsRef.current = 87;
    const { rerender } = render(<TmuxPaneXtermScreen />);
    fireEvent.click(screen.getByRole("button", { name: "Compose" }));
    const editor = screen.getByTestId("tmux-xterm-input");
    mockEmulatorHandle.render.mockClear();
    for (const value of ["a", "ab", "abc", "abcd"]) fireEvent.change(editor, { target: { value } });
    expect(mockEmulatorHandle.render).not.toHaveBeenCalled();
    contentRef.current += "new output";
    rerender(<TmuxPaneXtermScreen />);
    expect(mockEmulatorHandle.render).toHaveBeenCalledTimes(1);
    expect((editor as HTMLInputElement).value).toBe("abcd");
  });

  it("pages shared Codex only during live reading and hides redundant history controls", async () => {
    guarded.enabled = true;
    guarded.send.mockResolvedValue({ error: null });
    liveState.active = true;
    paneColsRef.current = 87;
    const { rerender } = render(<TmuxPaneXtermScreen />);
    expect(guarded.pull).toBeUndefined();
    liveState.codex = true;
    rerender(<TmuxPaneXtermScreen />);
    fireEvent.click(screen.getByRole("button", { name: "Terminal tools" }));
    expect(screen.queryByText("Older output")).toBeNull();
    expect(screen.getAllByText("Latest")).toHaveLength(1);
    expect(screen.getByText(/shared Codex/i)).toBeDefined();
    guarded.pull?.("earlier");
    guarded.pull?.("earlier");
    await vi.waitFor(() => expect(guarded.send).toHaveBeenCalledTimes(1));
    expect(guarded.send).toHaveBeenCalledWith(expect.objectContaining({
      expectedProgram: "codex", mode: "key", keys: "PageUp", sendEnter: false,
    }));
    autoRefreshRef.current = false;
    rerender(<TmuxPaneXtermScreen />);
    expect(guarded.pull).toBeUndefined();
    autoRefreshRef.current = true;
    liveState.password = true;
    rerender(<TmuxPaneXtermScreen />);
    expect(guarded.pull).toBeUndefined();
    liveState.password = false;
    rerender(<TmuxPaneXtermScreen />);
    fireEvent.click(screen.getByTestId("tmux-xterm-surface"));
    expect(guarded.pull).toBeUndefined();
  });

  it("honors jump to latest while an earlier page is awaiting its receipt", async () => {
    guarded.enabled = true;
    let release!: () => void;
    guarded.send.mockResolvedValue({ error: null }).mockImplementationOnce(() => new Promise((resolve) => {
      release = () => resolve({ error: null });
    }));
    liveState.active = true;
    liveState.codex = true;
    paneColsRef.current = 87;
    render(<TmuxPaneXtermScreen />);
    guarded.pull?.("earlier");
    await vi.waitFor(() => expect(guarded.send).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: "Jump to latest shared Codex output" }));
    release();
    await vi.waitFor(() => expect(guarded.send).toHaveBeenCalledTimes(2));
    expect(guarded.send.mock.calls.map(([data]) => data.keys)).toEqual(["PageUp", "C-End"]);
  });

  it("expands at the prompt and keeps the draft isolated from terminal keystrokes", async () => {
    liveState.active = true;
    paneColsRef.current = 64;
    const { rerender } = render(<TmuxPaneXtermScreen />);
    expect(screen.queryByTestId("tmux-xterm-input")).toBeNull();
    fireEvent.click(screen.getByTestId("tmux-xterm-surface"));
    const input = screen.getByTestId("tmux-xterm-input") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "review docs" } });
    guarded.input("x");
    expect(mockSendKeys).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Terminal tools" }));
    fireEvent.click(screen.getByTestId("tmux-xterm-slash-menu"));
    fireEvent.click(screen.getByText("/compact"));
    expect(input.value).toBe("/compact review docs");
    liveState.password = true;
    rerender(<TmuxPaneXtermScreen />);
    expect(screen.queryByTestId("tmux-xterm-input")).toBeNull();
    expect(screen.queryByText("Compose")).toBeNull();
    expect(screen.getByText(/Private input/)).toBeDefined();
    liveState.password = false;
    rerender(<TmuxPaneXtermScreen />);
    fireEvent.click(screen.getByTestId("tmux-xterm-surface"));
    expect((screen.getByTestId("tmux-xterm-input") as HTMLInputElement).value).toBe("/compact review docs");
  });

  it("requests native WebView focus for direct typing only", () => {
    liveState.active = true;
    paneColsRef.current = 64;
    const { rerender } = render(<TmuxPaneXtermScreen />);
    expect(mockEmulatorHandle.requestFocus).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Type directly in terminal" }));
    expect(mockEmulatorHandle.requestFocus).toHaveBeenCalledOnce();
    rerender(<TmuxPaneXtermScreen />);
    fireEvent.click(screen.getByRole("button", { name: "Compose" }));
    expect(mockEmulatorHandle.requestFocus).toHaveBeenCalledOnce();
  });

  it("keeps a grid-capable host read-only when metadata is unavailable", () => {
    liveState.active = true;
    liveState.unavailable = true;
    render(<TmuxPaneXtermScreen />);
    expect(screen.getByText(/Grid unavailable/)).toBeDefined();
    expect(screen.getByText("Reconnect")).toBeDefined();
    fireEvent.change(screen.getByTestId("tmux-recovery-draft"), { target: { value: "offline draft" } });
    expect(screen.getByDisplayValue("offline draft")).toBeDefined();
    expect(mockSendKeys).not.toHaveBeenCalled();
    expect(screen.queryByTestId("tmux-xterm-input")).toBeNull();
  });

  it("does not replace a draft when opening or selecting a slash command", () => {
    render(<TmuxPaneXtermScreen />);
    const input = screen.getByTestId("tmux-xterm-input") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "review docs" } });
    fireEvent.click(screen.getByTestId("tmux-xterm-slash-menu"));
    expect(input.value).toBe("review docs");
    fireEvent.click(screen.getByTestId("slash-command-compact"));
    expect(input.value).toBe("/compact review docs");
  });

  it("preserves the draft after a rejected send", async () => {
    mockSendKeys.mockResolvedValueOnce({ error: "pane unavailable" });
    render(<TmuxPaneXtermScreen />);
    const input = screen.getByTestId("tmux-xterm-input") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "deploy" } });
    fireEvent.click(screen.getByTestId("tmux-xterm-send-button"));
    await vi.waitFor(() => expect(screen.getByText(/pane unavailable/i)).toBeDefined());
    expect(input.value).toBe("deploy");
  });

  it("renders the xterm surface", () => {
    render(<TmuxPaneXtermScreen />);
    expect(screen.getByTestId("tmux-xterm-surface")).toBeDefined();
  });

  it("shows empty state when no agent is selected", () => {
    agentRef.current = null;
    render(<TmuxPaneXtermScreen />);
    expect(screen.getByText(/no agent selected/i)).toBeDefined();
    agentRef.current = mockAgent;
  });

  it("writes new content to the emulator when content changes (in-place repaint, no clear)", () => {
    const { rerender } = render(<TmuxPaneXtermScreen />);
    expect(mockEmulatorHandle.writeOutput).toHaveBeenCalledWith(contentRef.current);
    expect(mockEmulatorHandle.clear).not.toHaveBeenCalled();

    mockEmulatorHandle.writeOutput.mockClear();
    mockEmulatorHandle.clear.mockClear();
    contentRef.current = "$ pwd\n/home\n$ _";
    rerender(<TmuxPaneXtermScreen />);

    expect(mockEmulatorHandle.clear).not.toHaveBeenCalled();
    expect(mockEmulatorHandle.writeOutput).toHaveBeenCalledWith(contentRef.current);
  });

  it("always omits cols to fetch the pane's native-width content", () => {
    paneColsRef.current = 120;
    render(<TmuxPaneXtermScreen />);
    expect(hookArgsRef.current.cols).toBeUndefined();
    fireEvent.click(screen.getByTestId("tmux-width-original"));
    expect(hookArgsRef.current.cols).toBeUndefined();
  });

  it("checks the pane in one RPC and keeps key names literal in drafts", async () => {
    guarded.enabled = true;
    guarded.send.mockResolvedValueOnce({});
    render(<TmuxPaneXtermScreen />);
    fireEvent.change(screen.getByTestId("tmux-xterm-input"), { target: { value: "Enter" } });
    fireEvent.click(screen.getByTestId("tmux-xterm-send-button"));
    await vi.waitFor(() => expect(guarded.send).toHaveBeenCalledWith({
      paneId: "%0", panePid: 1234, sessionName: "dev", mode: "text", keys: "Enter", sendEnter: true,
    }));
    expect(guarded.list).not.toHaveBeenCalled();
  });

  it("batches raw keys behind a pending receipt in input order", async () => {
    guarded.enabled = true;
    let release!: (receipt: object) => void;
    guarded.send.mockReturnValueOnce(new Promise((resolve) => { release = resolve; })).mockResolvedValueOnce({});
    render(<TmuxPaneXtermScreen />);
    guarded.input("a");
    guarded.input("b");
    guarded.input("c");
    expect(guarded.send).toHaveBeenCalledTimes(1);
    release({});
    await vi.waitFor(() => expect(guarded.send).toHaveBeenCalledTimes(2));
    expect(guarded.send).toHaveBeenLastCalledWith(expect.objectContaining({ mode: "raw", keys: "bc" }));
  });

  it("does not dispatch queued raw keys across a recheck of the same pane", async () => {
    guarded.enabled = true;
    let release!: (receipt: object) => void;
    guarded.send.mockReturnValueOnce(new Promise((resolve) => { release = resolve; }));
    const view = (ready: boolean) => (
      <TmuxPaneVerified.Provider value={ready}><TmuxPaneXtermScreen /></TmuxPaneVerified.Provider>
    );
    const { rerender } = render(view(true));
    const surface = screen.getByTestId("tmux-xterm-surface");
    guarded.input("a");
    guarded.input("\r");
    rerender(view(false));
    guarded.input("x");
    rerender(view(true));
    release({});
    await vi.waitFor(() => expect(screen.getByText(/delivery unknown/i)).toBeDefined());
    expect(guarded.send).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("tmux-xterm-surface")).toBe(surface);
  });

  it("blocks the remainder of a raw burst after a rejected byte", async () => {
    guarded.enabled = true;
    guarded.send.mockResolvedValueOnce({ error: "pane gone" });
    render(<TmuxPaneXtermScreen />);
    guarded.input("-");
    guarded.input("n");
    guarded.input("\r");
    await vi.waitFor(() => expect(screen.getByText(/delivery unknown/i)).toBeDefined());
    expect(guarded.send).toHaveBeenCalledTimes(1);
    expect(guarded.send).toHaveBeenCalledWith(expect.objectContaining({ mode: "raw", keys: "-" }));
  });

  it("sends typed input with Enter when the send button is pressed", async () => {
    render(<TmuxPaneXtermScreen />);
    const input = screen.getByTestId("tmux-xterm-input");
    fireEvent.change(input, { target: { value: "hello world" } });
    fireEvent.click(screen.getByTestId("tmux-xterm-send-button"));

    await vi.waitFor(() => {
      expect(mockSendKeys).toHaveBeenCalledWith("%0", "hello world", true);
    });
  });

  it("sends a virtual key when a key button is pressed", async () => {
    render(<TmuxPaneXtermScreen />);
    fireEvent.click(screen.getByTestId("tmux-xterm-key-Enter"));

    await vi.waitFor(() => {
      expect(mockSendKeys).toHaveBeenCalledWith("%0", "Enter", false);
    });
  });

  it("sends 'continue' prompt with Enter when the continue button is pressed", async () => {
    render(<TmuxPaneXtermScreen />);
    fireEvent.click(screen.getByTestId("tmux-xterm-continue-button"));

    await vi.waitFor(() => {
      expect(mockSendKeys).toHaveBeenCalledWith("%0", "continue", true);
    });
  });

  it("refetches content after sending input", async () => {
    render(<TmuxPaneXtermScreen />);
    fireEvent.click(screen.getByTestId("tmux-xterm-key-Enter"));

    await vi.waitFor(() => {
      expect(mockRefetch).toHaveBeenCalled();
    });
  });

  it("toggles auto refresh off when the Auto toggle is pressed", () => {
    render(<TmuxPaneXtermScreen />);
    fireEvent.click(screen.getByText("Auto"));
    expect(mockSetAutoRefresh).toHaveBeenCalledWith(false);
  });

  it("shows a manual refresh button when auto refresh is off", () => {
    autoRefreshRef.current = false;
    render(<TmuxPaneXtermScreen />);
    expect(screen.getByTestId("tmux-xterm-refresh-button")).toBeDefined();
  });

  it("calls refetch when the manual refresh button is pressed", () => {
    autoRefreshRef.current = false;
    render(<TmuxPaneXtermScreen />);
    fireEvent.click(screen.getByTestId("tmux-xterm-refresh-button"));
    expect(mockRefetch).toHaveBeenCalled();
  });

  it("hides the input panel when the hide button is pressed", () => {
    render(<TmuxPaneXtermScreen />);
    expect(screen.getByTestId("tmux-xterm-input")).toBeDefined();
    fireEvent.click(screen.getByTestId("tmux-xterm-hide-input-button"));
    expect(screen.queryByTestId("tmux-xterm-input")).toBeNull();
  });

  it("shows the input panel when the floating show button is pressed", () => {
    render(<TmuxPaneXtermScreen />);
    fireEvent.click(screen.getByTestId("tmux-xterm-hide-input-button"));
    expect(screen.queryByTestId("tmux-xterm-input")).toBeNull();
    fireEvent.click(screen.getByTestId("tmux-xterm-show-input-button"));
    expect(screen.getByTestId("tmux-xterm-input")).toBeDefined();
  });

  it("loads more history when the History button is pressed", () => {
    render(<TmuxPaneXtermScreen />);
    fireEvent.click(screen.getByTestId("tmux-xterm-load-more-button"));
    expect(mockLoadMoreHistory).toHaveBeenCalled();
  });

  it.each([true, false])("wraps phones locally, switches width without a remount (grid=%s)", (live) => {
    const size = vi.spyOn(Dimensions, "get").mockReturnValue({ width: 360, height: 785, scale: 2, fontScale: 1 });
    try {
      liveState.active = live;
      paneColsRef.current = 170;
      const { rerender } = render(<TmuxPaneXtermScreen />);
      const button = (id: string) => screen.getByTestId("tmux-width-" + id);
      const key = emulatorPropsRef.current.streamKey;
      expect(key).toBeTruthy();
      expect(button("wrap").getAttribute("aria-selected")).toBe("true");
      for (const [id, cols, scale, pan] of [
        ["fit", 170, true, false], ["wrap", undefined, false, false], ["original", 170, false, true],
      ] as const) {
        fireEvent.click(button(id));
        expect(button(id).getAttribute("aria-selected")).toBe("true");
        expect(screen.getAllByRole("tab", { selected: true }).filter((el) =>
          el.dataset.testid?.startsWith("tmux-width-"))).toHaveLength(1);
        expect(hookArgsRef.current.cols).toBeUndefined();
        expect(emulatorPropsRef.current).toMatchObject({
          streamKey: key, forceCols: cols, fitToWidth: scale, allowHorizontalScroll: pan,
          dom: { scrollEnabled: true, style: { flex: 1 } },
        });
      }
      size.mockReturnValue({ width: 785, height: 360, scale: 2, fontScale: 1 });
      rerender(<TmuxPaneXtermScreen />);
      expect(button("original").getAttribute("aria-selected")).toBe("true");
      expect(mockSendKeys).not.toHaveBeenCalled();
    } finally {
      size.mockRestore();
    }
  });

  it("remembers a manual mode only for that pane and process, including with the keyboard hidden", () => {
    paneColsRef.current = 170;
    const first = render(<TmuxPaneXtermScreen />);
    fireEvent.click(screen.getByTestId("tmux-xterm-hide-input-button"));
    fireEvent.click(screen.getByTestId("tmux-width-original"));
    first.unmount();
    const second = render(<TmuxPaneXtermScreen />);
    expect(emulatorPropsRef.current.allowHorizontalScroll).toBe(true);
    agentRef.current = { ...mockAgent, panePid: 9876 };
    try {
      second.rerender(<TmuxPaneXtermScreen />);
      expect(emulatorPropsRef.current.allowHorizontalScroll).toBe(false);
      expect(mockSendKeys).not.toHaveBeenCalled();
    } finally {
      agentRef.current = mockAgent;
    }
  });

  it("keeps the full pane overview on wide screens", () => {
    const size = vi.spyOn(Dimensions, "get").mockReturnValue({ width: 1280, height: 800, scale: 1, fontScale: 1 });
    try {
      paneColsRef.current = 120;
      render(<TmuxPaneXtermScreen />);
      expect(screen.getByTestId("tmux-width-fit").getAttribute("aria-selected")).toBe("true");
      expect(emulatorPropsRef.current).toMatchObject({ forceCols: 120, fitToWidth: true, allowHorizontalScroll: false });
    } finally {
      size.mockRestore();
    }
  });
});
