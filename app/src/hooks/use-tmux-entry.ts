import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Keyboard, Platform, type TextInputInstance } from "react-native";
import { TmuxPaneVerified } from "@/contexts/tmux-pane-verified";
import { useTmuxAgentStore, type TmuxAgentOrPane } from "@/stores/tmux-agent-store";
import { stripAnsi } from "@/utils/tmux-option-parser";
import type { TmuxCursor } from "@server/generated/protocol-schemas";
import type { EntryMode, TmuxGrid } from "@/terminal/runtime/tmux-grid";
import type { TmuxCapturePaneResult } from "./use-tmux-capture-pane";
import { useTmuxPaneInput } from "./use-tmux-pane-input";
import { useTmuxAssistant } from "./use-tmux-assistant";
import { useTmuxBack } from "./use-tmux-back";

export interface ConsoleProps {
  agent: TmuxAgentOrPane;
  capture: TmuxCapturePaneResult;
  cursor: TmuxCursor;
  cols: number;
}

export function promptIsSensitive(content: string, cursor?: TmuxCursor) {
  const lines = stripAnsi(content).replace(/\n$/, "").split("\n");
  const index = cursor ? lines.length - cursor.rows + cursor.y : lines.length - 1;
  const near = lines.slice(Math.max(0, index - 1), index + 1).join(" ");
  return /password|passphrase|verification code|one.time (code|password)|\botp\b|authentication code|验证码|密码|口令|pin code|2fa|enter.*(token|secret|key)/i.test(near);
}

export function preferredMode(program: string, agentName: string | undefined, hasDraft: boolean): EntryMode {
  if (hasDraft) return "compose";
  if (/^(bash|zsh|sh|dash|ksh|fish|vim|vi|nvim|nano|emacs|less|top|htop|ssh)$/i.test(program)) return "terminal";
  if (agentName || /^(claude|codex|pi|kimi(-cli)?|opencode)$/i.test(program)) return "compose";
  return "terminal";
}

function useEntrySession(program: string, initial: EntryMode, blocked: boolean) {
  const [state, setState] = useState<{ program: string; mode: EntryMode; editing: boolean }>();
  const [focus, setFocus] = useState(0);
  const [panel, setPanel] = useState<"keys" | "tools" | null>(null);
  const [history, showHistory] = useState(false);
  const editor = useRef<TextInputInstance>(null);
  const transferToTerminal = useRef(false);
  const mode = state?.program === program ? state.mode : initial;
  const editing = !blocked && state?.program === program && state.editing;
  if (state && (state.program !== program || (blocked && state.editing))) setState(undefined);
  const close = useCallback(() => {
    transferToTerminal.current = false;
    setState((prev) => prev && { ...prev, editing: false });
    showHistory(false);
    setPanel(null);
  }, []);
  useLayoutEffect(() => {
    const listener = Keyboard.addListener?.("keyboardDidHide", () => {
      if (!transferToTerminal.current || blocked) return close();
      transferToTerminal.current = false;
      setState({ program, mode: "terminal", editing: true });
      setFocus((v) => v + 1);
    });
    return () => {
      transferToTerminal.current = false;
      listener?.remove();
    };
  }, [blocked, close, program]);
  function open(next = mode) {
    if (blocked) return;
    showHistory(false);
    setPanel(null);
    // Android rejects WebView focus while the native editor still owns the IME.
    // Keep that editor mounted until the OS completes the keyboard transition.
    transferToTerminal.current = Platform.OS === "android" && editing && mode !== "terminal" &&
      next === "terminal" && Keyboard.isVisible();
    if (transferToTerminal.current) {
      Keyboard.dismiss();
      return;
    }
    setState({ program, mode: next, editing: true });
    if (next === "terminal") setFocus((v) => v + 1);
    else editor.current?.focus();
  }
  function hide() {
    close();
    Keyboard.dismiss();
  }
  useTmuxBack(history ? () => showHistory(false) : panel ? () => setPanel(null) : editing ? hide : undefined);
  return { mode, editing, focus, open, hide, editor, panel, setPanel, history, showHistory };
}

export function useInputSeed(setText: (value: string) => void) {
  const seed = useTmuxAgentStore((s) => s.paneInputSeed);
  const clear = useTmuxAgentStore((s) => s.setPaneInputSeed);
  useEffect(() => {
    if (!seed) return;
    setText(seed);
    clear(null);
  }, [seed, clear, setText]);
  return seed;
}

export function useTmuxEntry({ agent, capture, cursor, cols }: ConsoleProps) {
  const verified = useContext(TmuxPaneVerified);
  const sensitive = useMemo(() => promptIsSensitive(capture.content, cursor), [capture.content, cursor]);
  const program = [cursor.program, cursor.alternate, sensitive].join("/");
  const unavailable = !verified || cursor.blocked || cursor.inMode || cursor.panePid !== agent.panePid || !!capture.error;
  const input = useTmuxPaneInput(agent, capture.afterInput ?? capture.refetch, { program: cursor.program, guard: program, blocked: unavailable });
  const seed = useInputSeed(input.setInputText);
  const agentName = "agentName" in agent ? agent.agentName : undefined;
  const blocked = unavailable || input.draft.status === "unknown";
  const [prefix, setPrefix] = useState<string | null>(null);
  const resolving = "resolvingAgent" in agent && agent.resolvingAgent;
  const initial = sensitive ? "terminal" : resolving ? "compose" : preferredMode(cursor.program, agentName, !!(input.inputText || seed));
  const session = useEntrySession(program, initial, blocked);
  const ai = useTmuxAssistant(sensitive || blocked ? null : agent, input.draft, capture.content,
    capture.refetch, input.setInputText, input.submit);
  const grid = useMemo<TmuxGrid>(() => ({
    cursor, cols, mode: session.mode, editing: session.editing, blocked,
  }), [cursor, cols, session.mode, session.editing, blocked]);
  const open = (mode?: EntryMode) => {
    if (!blocked) {
      setPrefix(null);
      capture.setAutoRefresh(true);
      session.open(mode);
    }
  };
  const paste = (text: string) => {
    if (blocked || !text || !grid.editing || grid.mode !== "terminal") return;
    if (sensitive) {
      if (!/[\r\n]/.test(text)) void input.sendKeys(text, false, "raw");
      return;
    }
    input.setInputText(input.inputText + text.replace(/\r\n?/g, "\n"));
    open("compose");
  };
  const receive = (data: string) => {
    if (data.length > 1 && /[\r\n]/.test(data)) { paste(data); return; }
    if (grid.editing && grid.mode === "terminal" && !blocked) void input.sendKeys(data, false, "raw");
  };
  return { ...session, open, grid, receive, paste, input, prefix, setPrefix, ai, agentName, agent, capture, sensitive, blocked };
}

export type TmuxEntry = ReturnType<typeof useTmuxEntry>;
