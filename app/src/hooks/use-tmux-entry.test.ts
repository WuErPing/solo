/**
 * @vitest-environment jsdom
 */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useTmuxRecoveryStore } from "@/stores/tmux-recovery-store";
import { promptIsSensitive } from "@/utils/tmux-option-parser";
import { preferredMode, useTmuxEntry, type ConsoleProps } from "./use-tmux-entry";

const host = vi.hoisted(() => ({ grid: true, send: vi.fn(), confirm: vi.fn() }));
const ime = vi.hoisted(() => ({ hide: () => {}, dismiss: vi.fn() }));
vi.mock("react-native", async (importOriginal) => ({
  ...await importOriginal<typeof import("react-native")>(),
  Platform: { OS: "android" },
  Keyboard: {
    isVisible: () => true,
    dismiss: ime.dismiss,
    addListener: (_event: string, fn: () => void) => {
      ime.hide = fn;
      return { remove: () => { ime.hide = () => {}; } };
    },
  },
}));
vi.mock("@/utils/confirm-dialog", () => ({ confirmDialog: host.confirm }));
vi.mock("expo-router", () => ({ useFocusEffect: vi.fn() }));
vi.mock("./use-tmux-back", () => ({ useTmuxBack: () => {} }));
vi.mock("@/utils/tmux-rpc", () => ({
  withLiveTmuxClient: async (_id: string, run: (client: unknown) => Promise<unknown>) => run({
    getLastServerInfoMessage: () => ({ capabilities: { guardedTmuxInput: true, tmuxGrid: host.grid } }),
    terminal: { tmuxSendInput: host.send },
  }),
}));

function props(content = "ready\n$ \n\n"): ConsoleProps {
  return {
    agent: { paneId: "%1", panePid: 42, serverId: "host", serverLabel: "Work", sessionName: "local",
      currentCmd: "zsh", workingDir: "/tmp", windowName: "bash", paneIndex: 0 },
    capture: { content, refetch: vi.fn(), setAutoRefresh: vi.fn(), error: null, isLoading: false,
      isLoadingMore: false, autoRefresh: true, scrollbackLines: 100, defaultBg: null, defaultFg: null,
      paneCols: 40, loadMoreHistory: vi.fn(), hasMoreHistory: true },
    cols: 40,
    cursor: { program: "zsh", panePid: 42, x: 2, y: 1, rows: 3, alternate: false, visible: true, inMode: false, blocked: false },
  };
}

describe("terminal entry", () => {
  afterEach(() => {
    cleanup();
    useTmuxRecoveryStore.setState({ drafts: {} });
    host.grid = true;
    vi.clearAllMocks();
  });

  it("prefers direct keys for a shell or editor and local composition for agent prompts", () => {
    expect(preferredMode("bash", "codex", false)).toBe("terminal");
    expect(preferredMode("vim", undefined, false)).toBe("terminal");
    expect(preferredMode("node", "pi", false)).toBe("compose");
    expect(preferredMode("kimi", undefined, false)).toBe("compose");
    expect(preferredMode("bash", undefined, true)).toBe("compose");
    expect(promptIsSensitive("x\nPassword: \nfooter\n", props().cursor)).toBe(true);
  });

  it("keeps an editable local draft through failed captures and never sends it after recovery", async () => {
    const data = props();
    const { result, rerender } = renderHook(useTmuxEntry, { initialProps: data });
    const failed = { ...data, capture: { ...data.capture, error: "Pane changed" } };
    rerender(failed);
    act(() => result.current.open("terminal"));
    expect(result.current.editing).toBe(false);
    act(() => result.current.open("compose"));
    expect(result.current.editing).toBe(true);
    act(() => { result.current.input.setInputText("local"); });
    expect(result.current.input.disabled).toBe(true);
    await act(async () => {
      result.current.input.submit();
      result.current.receive("a");
      await result.current.input.sendKeys("Enter");
    });
    rerender(data);
    expect(result.current.input.disabled).toBe(false);
    rerender(failed);
    expect(result.current.editing).toBe(true);
    expect(result.current.input.inputText).toBe("local");
    expect(host.send).not.toHaveBeenCalled();
  });

  it("cancels a pending paste if a password prompt appears in the same program", async () => {
    let confirm!: (accepted: boolean) => void;
    host.confirm.mockReturnValue(new Promise((resolve) => { confirm = resolve; }));
    const { result, rerender } = renderHook(useTmuxEntry, { initialProps: props() });
    act(() => result.current.open());
    act(() => result.current.receive("foo\rbar"));
    expect(result.current.mode).toBe("compose");
    act(() => result.current.input.submit());
    expect(host.confirm).toHaveBeenCalledOnce();
    rerender(props("x\nPassword: \nfooter\n"));
    expect(result.current.editing).toBe(false);
    expect(result.current.ai.hidden).toBe(true);
    await act(async () => confirm(true));
    expect(host.send).not.toHaveBeenCalled();
    expect(result.current.input.inputText).toBe("foo\nbar");
  });

  it("waits for Android to release Compose before focusing the terminal, then allows normal dismissal", () => {
    const { result } = renderHook(useTmuxEntry, { initialProps: props() });
    act(() => result.current.open("compose"));
    act(() => result.current.open("terminal"));
    expect(ime.dismiss).toHaveBeenCalledOnce();
    expect(result.current.focus).toBe(0);
    act(() => ime.hide());
    expect(result.current.mode).toBe("terminal");
    expect(result.current.editing).toBe(true);
    expect(result.current.focus).toBe(1);
    act(() => ime.hide());
    expect(result.current.editing).toBe(false);
  });

  it("cancels a pending Android focus transfer if the foreground changes", () => {
    const { result, rerender } = renderHook(useTmuxEntry, { initialProps: props() });
    act(() => result.current.open("ai"));
    act(() => result.current.open("terminal"));
    rerender(props("x\nPassword: \nfooter\n"));
    act(() => ime.hide());
    expect(result.current.editing).toBe(false);
    expect(result.current.focus).toBe(0);
  });

  it("never falls back to unguarded writes when capabilities change", async () => {
    const { result } = renderHook(useTmuxEntry, { initialProps: props() });
    act(() => result.current.open());
    host.grid = false;
    await act(async () => { result.current.receive("x"); });
    expect(host.send).not.toHaveBeenCalled();
    expect(result.current.input.draft.status).toBe("unknown");
  });
});
