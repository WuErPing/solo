import React, { useLayoutEffect, useMemo, useRef, useState } from "react";
import { KeyboardAvoidingView, Platform, Pressable, Text, View, type ViewInstance } from "react-native";
import { ArrowDownToLine } from "lucide-react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import { tmuxText as t } from "@/utils/tmux-text";
import { TmuxConsoleHeader } from "@/components/tmux-console-header";
import { useAppVisible } from "@/hooks/use-app-visible";
import { useTerminalResidency } from "@/hooks/use-terminal-residency";
import TerminalEmulator, { type TerminalEmulatorHandle } from "@/components/terminal-emulator";
import { ConsoleControls } from "@/components/tmux-console-controls";
import { PaneAction, TmuxSendFeedback } from "@/components/tmux-send-feedback";
import { AssistantPanel } from "@/components/tmux-assistant";
import { InlineEditor, SlashChoices } from "@/components/tmux-inline-editor";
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

// A native draft edit must not serialize a potentially large snapshot to the
// DOM. Expose stable handlers that read only the most recently committed entry.
const GridTerminal = React.memo(TerminalEmulator);

function Surface({ entry, width, terminal, page }: {
  page: ReturnType<typeof useCodexPaging>;
  entry: TmuxEntry; width: ReturnType<typeof useTmuxWidth>["terminal"]; terminal: React.RefObject<TerminalEmulatorHandle | null>;
}) {
  const { theme } = useUnistyles();
  const resident = useTerminalResidency(useAppVisible());
  const [resync, setResync] = useState<string>();
  const [anchor, setAnchor] = useState<GridAnchor | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const colors = useMemo(() => toXtermTheme(theme.colors.terminal), [theme.colors.terminal]);
  const container = useRef<ViewInstance>(null);
  const [nativeFocus, setNativeFocus] = useState(0);
  const latest = useRef({ entry, page });
  useLayoutEffect(() => { latest.current = { entry, page }; });
  useLayoutEffect(() => {
    if (!resident) latest.current.entry.capture.releaseHistory?.();
  }, [resident]);
  const handlers = useMemo(() => ({
    onInput: (text: string) => latest.current.entry.receive(text),
    onMiss: () => setResync(latest.current.entry.capture.contentHash),
    onHistory: (edge: "older" | "latest") => {
      const { capture } = latest.current.entry;
      if (edge === "latest") capture.releaseHistory?.();
      else if (capture.hasMoreHistory && !capture.isLoadingMore) {
        // The console stays interactive while reading. Let the daemon
        // stitch the short live window until the user returns to the edge.
        capture.loadMoreHistory();
      }
    },
    onGridPaste: (text: string) => latest.current.entry.paste(text),
    onGridTap: () => latest.current.entry.open(),
    pull: (edge: "earlier" | "newer") => void latest.current.page?.(edge === "earlier" ? "PageUp" : "PageDown"),
  }), []);
  const { contentHash, delta, content } = entry.capture;
  const patch = contentHash && contentHash !== resync ? delta : undefined;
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
    {resident && <GridTerminal ref={terminal} dom={terminalDomProps} streamKey={paneKey(entry.agent)}
      testId="tmux-xterm-surface" convertEol xtermTheme={colors} tmuxGrid={entry.grid}
      snapshotText={patch ? "" : content} gridHash={contentHash} gridPatch={patch}
      onGridMiss={handlers.onMiss} onGridHistory={handlers.onHistory} onInput={handlers.onInput}
      onGridEdgePull={page ? handlers.pull : undefined}
      onGridPaste={handlers.onGridPaste} onGridTap={handlers.onGridTap}
      onGridAnchor={setAnchor} focusRequestToken={Platform.OS === "android" ? nativeFocus : focus} {...width} />}
    {entry.editing && entry.mode !== "terminal" && (
      <InlineEditor entry={entry} anchor={anchor} width={size.width} height={size.height} />
    )}
  </View>;
}

function statusHint(entry: TmuxEntry, paging: boolean) {
  if (entry.capture.error) return entry.sensitive
    ? t("连接中断，私密输入已暂停", "Disconnected. Private input paused.")
    : t("窗格连接中断，可继续编辑草稿", "Pane unavailable. You can still edit your draft.");
  if (entry.grid.cursor.inMode) return t("退出 tmux 复制模式后可输入", "tmux copy mode · leave copy mode to type");
  if (entry.grid.cursor.blocked) return t("窗口已关闭或开启了同步输入", "Pane closed or synchronized input enabled");
  if (entry.blocked && entry.input.draft.status !== "unknown") return t("正在恢复连接…", "Reconnecting…");
  if (entry.sensitive) return t("私密输入 · 按键直接发送到主机", "Private input · terminal only");
  if (!entry.capture.autoRefresh) return t("已暂停画面刷新，主机仍在运行", "Refresh paused · the host is still running");
  if (entry.editing && entry.mode === "terminal") return t("直接输入 · 每次按键都发到主机", "Direct input · each key goes to the host");
  if (entry.editing && entry.mode === "compose") return t("编辑完成后点「发送」，换行不会提交", "Tap Send to submit. Enter adds a line.");
  if (entry.editing && entry.mode === "ai") return t("描述任务，交给 AI 助手处理", "Describe a task for the AI assistant");
  if (paging) return t("滑到顶部或底部再滑一次，电脑上的 Codex 同步翻页", "Pull again at either edge to page shared Codex");
}

export function TmuxLiveConsole(props: ConsoleProps) {
  const { theme } = useUnistyles();
  const entry = useTmuxEntry(props);
  const { agent, input, ai } = entry;
  const width = useTmuxWidth(agent, entry.grid.cols);
  const terminal = useRef<TerminalEmulatorHandle>(null);
  const page = useCodexPaging(entry);
  const hint = statusHint(entry, !!page);
  return <KeyboardAvoidingView style={styles.container} behavior={Platform.OS === "ios" ? "padding" : "height"}>
    <TmuxConsoleHeader title={entry.agentName ?? props.cursor.program}
      subtitle={agent.sessionName + " / " + agent.windowName} width={width}>
      <Pressable accessibilityRole="button" accessibilityLabel={page
        ? t("回到最新，电脑上的 Codex 同步跳转", "Jump to latest shared Codex output")
        : t("回到最新输出", "Jump to latest output")}
        onPointerDown={Platform.OS === "web" ? (event) => event.preventDefault() : undefined}
        onPress={() => {
          terminal.current?.scrollToBottom();
          void page?.("C-End");
        }}
        style={({ pressed }) => [styles.jump, pressed && styles.pressed]}>
        <ArrowDownToLine size={16} color={theme.colors.foreground} />
        <Text style={styles.jumpText}>{t("最新", "Latest")}</Text>
      </Pressable>
    </TmuxConsoleHeader>
    <Surface entry={entry} width={width.terminal} terminal={terminal} page={page} />
    <TmuxSendFeedback draft={input.draft} dismiss={input.dismiss} />
    {entry.capture.error ? <View style={styles.recovery}>
      <Text style={[styles.hint, { flex: 1 }]}>{hint}</Text>
      <PaneAction label={t("重新连接", "Reconnect")} onPress={entry.capture.reconnect ?? entry.capture.refetch} />
    </View> : hint && <Text accessibilityLiveRegion="polite" style={styles.hint}>{hint}</Text>}
    {!entry.sensitive && <AssistantPanel ai={ai} />}
    {!entry.panel && !entry.history && <SlashChoices entry={entry} />}
    <ConsoleControls entry={entry} />
  </KeyboardAvoidingView>;
}

const styles = StyleSheet.create((theme) => ({
  jump: { minWidth: 44, minHeight: 44, alignItems: "center", justifyContent: "center", gap: 1 },
  jumpText: { fontSize: 11, color: theme.colors.foreground, fontWeight: "600" },
  pressed: { opacity: 0.68 },
  container: { flex: 1, backgroundColor: theme.colors.background },
  terminal: { flex: 1, minHeight: 0, backgroundColor: theme.colors.terminal.background },
  recovery: { flexDirection: "row", alignItems: "center", paddingHorizontal: 8, backgroundColor: theme.colors.surface0 },
  hint: { fontSize: 12, lineHeight: 16, textAlign: "center", color: theme.colors.foregroundMuted,
    backgroundColor: theme.colors.surface0, paddingHorizontal: 6, paddingVertical: 4 },
}));
