import React, { useLayoutEffect, useMemo, useRef, useState } from "react";
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, Text, View, type ViewInstance } from "react-native";
import { ArrowDownToLine } from "lucide-react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import { router } from "expo-router";
import { TmuxConsoleHeader } from "@/components/tmux-console-header";
import TerminalEmulator, { type TerminalEmulatorHandle } from "@/components/terminal-emulator";
import { TmuxKeyBar } from "@/components/tmux-key-bar";
import { TmuxSendFeedback } from "@/components/tmux-send-feedback";
import { AssistantPanel } from "@/components/tmux-assistant";
import { ConsoleHistory, ConsoleKey, InlineEditor, SlashChoices } from "@/components/tmux-inline-editor";
import { useTmuxWidth } from "@/hooks/use-tmux-width";
import { useTmuxEntry, type ConsoleProps, type TmuxEntry } from "@/hooks/use-tmux-entry";
import type { GridAnchor } from "@/terminal/runtime/tmux-grid";
import { paneKey } from "@/stores/tmux-recovery-store";
import { requestTerminalFocus } from "@/utils/focus-terminal";
import { toXtermTheme } from "@/utils/to-xterm-theme";

export const terminalDomProps = {
  style: { flex: 1 },
  matchContents: false,
  scrollEnabled: true,
  nestedScrollEnabled: true,
  overScrollMode: "never" as const,
  bounces: false,
  automaticallyAdjustContentInsets: false,
  contentInsetAdjustmentBehavior: "never" as const,
};

function ConsoleBar({ entry }: { entry: TmuxEntry }) {
  const { ai, editing, mode, input, sensitive, blocked } = entry;
  const raw = mode === "terminal";
  const key = (value: string) => void input.sendKeys(value);
  function settings() {
    entry.hide();
    ai.setPanel("options");
  }
  function plan() {
    if (ai.active) { ai.setPanel("none"); return; }
    if (!input.inputText.trim()) { entry.open("ai"); return; }
    void ai.start();
    entry.hide();
  }
  return <View style={styles.bar}>
    <ScrollView horizontal keyboardShouldPersistTaps="always" showsHorizontalScrollIndicator={false}
      contentContainerStyle={styles.row}>
      <ConsoleKey label="Terminal" name="Type directly in terminal" disabled={blocked}
        active={raw} action={() => entry.open("terminal")} />
      {!sensitive && <ConsoleKey label={input.inputText ? "Compose •" : "Compose"} name="Compose"
        active={mode === "compose"} disabled={blocked} action={() => entry.open("compose")} />}
      {!ai.hidden && <ConsoleKey label="✦ AI" name="AI terminal assistant" active={mode === "ai"}
        action={plan} hold={settings} disabled={ai.busy || !ai.enabled} />}
      {!ai.hidden && editing && mode === "ai" && <ConsoleKey name="Choose analysis model"
        label={(ai.model?.label.split(" · ").pop() ?? (ai.prefs.model ? "Model" : "Local")) + " ▾"} action={settings} />}
      <ConsoleKey label="Esc" disabled={blocked} action={() => key("Escape")} />
      <ConsoleKey label="↑" name="Up" disabled={blocked} action={() => key("Up")} />
      <ConsoleKey label="↓" name="Down" disabled={blocked} action={() => key("Down")} />
      <ConsoleKey label="Tab" disabled={blocked} action={() => key("Tab")} />
    </ScrollView>
    {editing && <ConsoleKey label="⌄" name="Hide keyboard" action={entry.hide} />}
    <ConsoleKey label="•••" active={entry.more} name="Terminal tools"
      action={() => { entry.showHistory(false); entry.expand(!entry.more); }} />
  </View>;
}

function Tools({ entry }: { entry: TmuxEntry }) {
  const { capture, input, sensitive } = entry;
  function slash() {
    entry.open("compose");
    if (input.inputText) entry.setPrefix(input.inputText);
    else input.setInputText("/");
  }
  return <>
    {!sensitive && !entry.blocked && <TmuxKeyBar
      onSendKey={(key) => void input.sendKeys(key)}
      onSendCommand={(text) => void input.sendKeys(text, true)}
      onRequestSlashMenu={slash} content={capture.content} testIDPrefix="tmux-xterm"
      extraButtons={[
        { key: "continue", label: "Continue", onPress: () => void input.sendKeys("continue", true) },
        { key: "commands", label: "History", onPress: () => entry.showHistory(!entry.history) },
      ]} />}
    <ScrollView horizontal keyboardShouldPersistTaps="always" style={styles.tools}>
      {(!capture.autoRefresh || capture.error) && <ConsoleKey label="Refresh" action={capture.refetch} />}
      <ConsoleKey label={capture.autoRefresh ? "Pause refresh" : "Resume refresh"} action={() => capture.setAutoRefresh(!capture.autoRefresh)} />
      {capture.hasMoreHistory && <ConsoleKey label="Older output" action={capture.loadMoreHistory} disabled={capture.isLoadingMore} />}
      <ConsoleKey label="Reader" action={() => router.replace("/tmux-pane")} />
    </ScrollView>
  </>;
}

function useCodexPaging(entry: TmuxEntry) {
  const { capture, grid, input, ai } = entry;
  const { cursor } = grid;
  const enabled = cursor.codexPaging && cursor.program === "codex" && cursor.alternate &&
    !entry.blocked && !entry.editing && !entry.sensitive && !entry.history && !ai.active && !ai.busy &&
    capture.autoRefresh && !capture.isLoadingMore && input.draft.status !== "failed";
  const paging = useRef<{ key: string } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const active = useRef(false);
  useLayoutEffect(() => {
    active.current = !!enabled;
    return () => {
      active.current = false;
      clearTimeout(timer.current);
      paging.current = null;
    };
  }, [enabled]);

  async function page(key: "PageUp" | "PageDown" | "C-End") {
    // The pane writer orders an explicit jump after a pending swipe.
    if (!active.current || (paging.current && (key !== "C-End" || paging.current.key === key))) return;
    clearTimeout(timer.current);
    const request = { key };
    paging.current = request;
    await input.sendKeys(key, false, "page");
    // The key receipt can precede the Codex redraw. Retry only the read.
    if (paging.current === request) timer.current = setTimeout(() => {
      paging.current = null;
      capture.refetch();
    }, 250);
  }
  return enabled ? page : undefined;
}

function Surface({ entry, width, terminal, page }: {
  page: ReturnType<typeof useCodexPaging>;
  entry: TmuxEntry; width: ReturnType<typeof useTmuxWidth>["terminal"]; terminal: React.RefObject<TerminalEmulatorHandle | null>;
}) {
  const { theme } = useUnistyles();
  const [anchor, setAnchor] = useState<GridAnchor | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const colors = useMemo(() => toXtermTheme(theme.colors.terminal), [theme.colors.terminal]);
  const container = useRef<ViewInstance>(null);
  const [nativeFocus, setNativeFocus] = useState(0);
  const direct = entry.editing && entry.mode === "terminal";
  const focus = entry.focus;
  useLayoutEffect(() => {
    if (!direct || !focus) return;
    let active = true;
    let frame: number | undefined;
    // On older builds the native module may be absent. Keep DOM focus working.
    const proceed = () => {
      if (!active || Platform.OS !== "android") return;
      frame = requestAnimationFrame(() => setNativeFocus(focus));
    };
    void requestTerminalFocus(container.current).then(proceed, proceed);
    return () => {
      active = false;
      if (frame !== undefined) cancelAnimationFrame(frame);
    };
  }, [direct, focus]);
  return <View ref={container} collapsable={false} style={styles.terminal}
    onLayout={({ nativeEvent: { layout } }) => setSize(layout)}>
    <TerminalEmulator ref={terminal} dom={terminalDomProps} streamKey={paneKey(entry.agent)}
      testId="tmux-xterm-surface" convertEol xtermTheme={colors} tmuxGrid={entry.grid}
      snapshotText={entry.capture.content} onInput={entry.receive}
      onGridEdgePull={page ? (edge) => void page(edge === "earlier" ? "PageUp" : "PageDown") : undefined}
      onGridPaste={entry.paste} onGridTap={() => entry.open()}
      onGridAnchor={setAnchor} focusRequestToken={Platform.OS === "android" ? nativeFocus : focus} {...width} />
    {entry.editing && entry.mode !== "terminal" && (
      <InlineEditor entry={entry} anchor={anchor} width={size.width} height={size.height} />
    )}
  </View>;
}

function statusHint(entry: TmuxEntry) {
  if (entry.capture.error) return entry.capture.error;
  if (entry.grid.cursor.inMode) return "tmux copy mode · leave copy mode to type";
  if (entry.grid.cursor.blocked) return "Pane closed or synchronized input enabled";
  if (entry.sensitive) return "Private input · terminal only";
  if (entry.editing && entry.mode === "terminal") return "Live · keys go directly to this pane";
}

export function TmuxLiveConsole(props: ConsoleProps) {
  const { theme } = useUnistyles();
  const entry = useTmuxEntry(props);
  const { agent, input, ai } = entry;
  const width = useTmuxWidth(agent, entry.grid.cols);
  const terminal = useRef<TerminalEmulatorHandle>(null);
  const page = useCodexPaging(entry);
  const hint = statusHint(entry) ?? (page ? "Pull again at either edge to page shared Codex" : undefined);
  return <KeyboardAvoidingView style={styles.container} behavior={Platform.OS === "ios" ? "padding" : "height"}>
    <TmuxConsoleHeader title={entry.agentName ?? props.cursor.program}
      subtitle={agent.sessionName + " / " + agent.windowName} width={width}>
      <Pressable accessibilityRole="button" accessibilityLabel={page ? "Jump to latest shared Codex output" : "Jump to latest output"}
        onPointerDown={Platform.OS === "web" ? (event) => event.preventDefault() : undefined}
        onPress={() => {
          terminal.current?.scrollToBottom();
          void page?.("C-End");
        }}
        style={({ pressed }) => [styles.jump, pressed && styles.pressed]}>
        <ArrowDownToLine size={18} color={theme.colors.foregroundMuted} />
      </Pressable>
    </TmuxConsoleHeader>
    <Surface entry={entry} width={width.terminal} terminal={terminal} page={page} />
    <TmuxSendFeedback draft={input.draft} dismiss={input.dismiss} />
    {hint && <Text style={styles.hint}>{hint}</Text>}
    {!entry.sensitive && <AssistantPanel ai={ai} />}
    {!entry.blocked && !entry.sensitive && entry.history && <ConsoleHistory entry={entry} />}
    {!entry.history && <SlashChoices entry={entry} />}
    {entry.more && <Tools entry={entry} />}
    <ConsoleBar entry={entry} />
  </KeyboardAvoidingView>;
}

const styles = StyleSheet.create((theme) => ({
  jump: { width: 38, height: 44, alignItems: "center", justifyContent: "center" },
  pressed: { opacity: 0.68 },
  container: { flex: 1, backgroundColor: theme.colors.background },
  terminal: { flex: 1, minHeight: 0, backgroundColor: theme.colors.terminal.background },
  hint: { fontSize: 12, color: theme.colors.foregroundMuted, paddingHorizontal: 12, paddingVertical: 3 },
  bar: { flexDirection: "row", alignItems: "center", paddingHorizontal: 6, paddingVertical: 4, borderTopWidth: 1,
    borderColor: theme.colors.border, backgroundColor: theme.colors.surface1 },
  row: { flexDirection: "row", alignItems: "center", gap: 2 },
  tools: { flexGrow: 0, maxHeight: 44 },
}));
