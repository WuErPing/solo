import { promptIsSensitive } from "@/utils/tmux-option-parser";
import { router } from "expo-router";
import { tmuxText as t } from "@/utils/tmux-text";
import { AssistantButton, AssistantPanel } from "@/components/tmux-assistant";
import { useTmuxAssistant } from "@/hooks/use-tmux-assistant";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  View,
  Text,
  Pressable,
  ScrollView,
  TextInput,
  type TextInputInstance,
} from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import { Check, Send, Clock, Play } from "lucide-react-native";
import { TmuxPaneHeader } from "./tmux-pane-header";
import { TmuxPaneOutput } from "./tmux-pane-output";
import { BackHeader } from "@/components/headers/back-header";
import { ErrorBoundary } from "@/components/error-boundary";
import { TmuxKeyBar } from "@/components/tmux-key-bar";
import { useTmuxCapturePane } from "@/hooks/use-tmux-capture-pane";
import { useAggregatedTmuxAgents } from "@/hooks/use-tmux-agents";
import { useAppSettings } from "@/hooks/use-settings";
import { filterSlashCommands } from "@/constants/agent-commands";
import { useTmuxBack } from "@/hooks/use-tmux-back";
import { useTmuxPaneInput } from "@/hooks/use-tmux-pane-input";
import { TmuxSendFeedback } from "@/components/tmux-send-feedback";
import { paneKey, useTmuxRecoveryStore } from "@/stores/tmux-recovery-store";
import { useTmuxAgentStore } from "@/stores/tmux-agent-store";
import { resolveTerminalColors } from "@/utils/resolve-terminal-colors";
import {
  TERMINAL_THEME_PRESETS,
  type TerminalThemeId,
} from "@/styles/terminal-themes";

export function TmuxPaneScreen({ reader = false }: { reader?: boolean }) {
  return (
    <ErrorBoundary fallbackLabel="Tmux pane encountered an error">
      <TmuxPaneScreenInner reader={reader} />
    </ErrorBoundary>
  );
}

function TmuxPaneScreenInner({ reader }: { reader: boolean }) {
  const { theme } = useUnistyles();
  const { settings, updateSettings } = useAppSettings();
  const agent = useTmuxAgentStore((s) => s.selectedAgent);
  const key = agent ? paneKey(agent) : "";
  const [savedScroll] = useState(() => useTmuxRecoveryStore.getState().drafts[key]?.scroll);
  const paneInputSeed = useTmuxAgentStore((s) => s.paneInputSeed);
  const setPaneInputSeed = useTmuxAgentStore((s) => s.setPaneInputSeed);
  const capture = useTmuxCapturePane(
    agent?.serverId ?? "",
    agent?.paneId ?? "",
    Boolean(agent),
    undefined,
    key,
    savedScroll?.lines,
  );
  const terminalThemeId = settings.terminalTheme;

  const terminalColors = useMemo(
    () =>
      resolveTerminalColors(
        terminalThemeId,
        theme.colors.terminal,
        TERMINAL_THEME_PRESETS[terminalThemeId as Exclude<typeof terminalThemeId, "system" | "auto">],
      ),
    [terminalThemeId, theme.colors.terminal],
  );
  const { content, refetch, autoRefresh, setAutoRefresh } = capture;
  const sensitive = useMemo(() => capture.sensitive ?? promptIsSensitive(content ?? "", capture.cursor), [capture.sensitive, content, capture.cursor]);
  const { cursor } = capture;
  const missingGrid = !!capture.supportsGrid && !cursor;
  const blocked = !!capture.verifying || !!capture.historyBlocked || sensitive || missingGrid || !!capture.error ||
    !!(cursor && (cursor.panePid !== agent?.panePid || cursor.inMode || cursor.blocked));
  const { inputText, setInputText, sendKeys, submit, draft, dismiss, disabled } = useTmuxPaneInput(agent, capture.afterInput ?? refetch, {
    program: cursor?.program ?? "", guard: String(cursor?.alternate), blocked,
  });
  const ai = useTmuxAssistant(blocked ? null : agent, draft, content ?? "", refetch, setInputText, submit);
  const [showHistory, setShowHistory] = useState(false);

  useEffect(() => {
    if (!paneInputSeed) {
      return;
    }
    setInputText(paneInputSeed);
    setPaneInputSeed(null);
  }, [paneInputSeed, setPaneInputSeed, setInputText]);
  const { commandHistory, inputHistory, isLoading: historyLoading, error: historyError } =
    useAggregatedTmuxAgents({ serverId: agent?.serverId, enabled: showHistory });

  const agentName = agent && "agentName" in agent ? agent.agentName : undefined;
  const [prefixDraft, setPrefixDraft] = useState(false);
  const [hiddenSlash, setHiddenSlash] = useState<string | null>(null);
  const slashCommands = useMemo(
    () => hiddenSlash === inputText ? [] : filterSlashCommands(agentName ?? "", prefixDraft ? "/" : inputText),
    [agentName, inputText, hiddenSlash, prefixDraft],
  );
  const [selectMode, setSelectMode] = useState(false);
  const [inputPanelHidden, setInputPanelHidden] = useState(reader);
  const preSelectAutoRefreshRef = useRef<boolean | null>(null);
  const inputRef = useRef<TextInputInstance>(null);

  const slashAvailable = filterSlashCommands(agentName ?? "", "/").length > 0;
  const sending = draft.status === "sending";
  const delivered = draft.status === "sent" && !inputText;
  const showReceipt = sending || delivered;
  const problem = draft.status === "failed" || draft.status === "unknown";

  function openCommands() {
    setShowHistory(false);
    setHiddenSlash(null);
    setPrefixDraft(Boolean(inputText && !filterSlashCommands(agentName ?? "", inputText).length));
    if (!inputText) setInputText("/");
    inputRef.current?.focus();
  }

  function changeInput(text: string) {
    setShowHistory(false);
    setPrefixDraft(false);
    setHiddenSlash(null);
    setInputText(text);
  }

  function fillInput(text: string) {
    changeInput(text);
    inputRef.current?.focus();
  }

  const toggleSelectMode = useCallback(() => {
    if (!selectMode) {
      preSelectAutoRefreshRef.current = autoRefresh;
      setAutoRefresh(false);
    } else {
      setAutoRefresh(preSelectAutoRefreshRef.current ?? false);
      preSelectAutoRefreshRef.current = null;
    }
    setSelectMode(!selectMode);
  }, [selectMode, autoRefresh, setAutoRefresh]);

  useTmuxBack(showHistory ? () => setShowHistory(false)
    : selectMode ? toggleSelectMode
    : slashCommands.length ? () => setHiddenSlash(inputText) : undefined);

  const handleTerminalThemeChange = useCallback(
    (id: TerminalThemeId) => {
      updateSettings({ terminalTheme: id });
    },
    [updateSettings],
  );

  if (!agent) {
    return (
      <View style={styles.container}>
        <BackHeader title="Tmux Pane" />
        <View style={styles.centerContent}>
          <Text style={styles.emptyText}>No agent selected</Text>
        </View>
      </View>
    );
  }

  return (
    <KeyboardAvoidingView
      style={styles.container}
      behavior={Platform.OS === "ios" ? "padding" : "height"}
    >
      <TmuxPaneHeader
        agent={agent}
        terminalTheme={terminalThemeId}
        setTheme={handleTerminalThemeChange}
        autoRefresh={autoRefresh}
        toggleAuto={() => setAutoRefresh(!autoRefresh)}
        refresh={refetch}
        selectMode={selectMode}
        toggleSelect={toggleSelectMode}
        inputHidden={inputPanelHidden}
        toggleInput={() => {
          setShowHistory(false);
          setInputPanelHidden((prev) => !prev);
        }}
      />
      <TmuxPaneOutput
        key={key}
        capture={capture}
        inputHidden={inputPanelHidden}
        onPage={agentName?.toLowerCase() === "pi" && capture.piPaging ? sendKeys : undefined}
        pageDisabled={sending || draft.status === "unknown"}
        identity={key}
        savedScroll={savedScroll}
        terminalColors={terminalColors}
        selectMode={selectMode}
      />
      {capture.historyBlocked && !inputPanelHidden && (
        <Text style={{ padding: 8, color: theme.colors.foregroundMuted }}>
          {t("正在核验最新画面…", "Checking the latest prompt…")}
        </Text>
      )}
      {problem && <TmuxSendFeedback draft={draft} dismiss={dismiss} />}
      {missingGrid && !capture.isLoading && <Pressable accessibilityRole="button" onPress={refetch}>
        <Text style={{ padding: 14, color: theme.colors.primary }}>Grid unavailable · tap to retry</Text>
      </Pressable>}
      {inputPanelHidden && !sensitive && <View style={styles.readerBar}>
        <Pressable accessibilityRole="button" testID="tmux-reader-return" style={styles.readerAction}
          onPress={() => router.replace("/tmux-pane-xterm")}>
          <Text style={styles.readerText}>{t("返回终端", "Back to terminal")}</Text>
        </Pressable>
        {selectMode ? <Text style={styles.readerNote}>{t("长按文字即可复制", "Long press text to copy")}</Text>
          : <Pressable accessibilityRole="button" testID="tmux-reader-select" style={styles.readerAction} onPress={toggleSelectMode}>
            <Text style={styles.readerText}>{t("选择文字", "Select text")}</Text>
          </Pressable>}
      </View>}
      {!missingGrid && sensitive && <Pressable accessibilityRole="button" onPress={() => router.replace("/tmux-pane-xterm")}>
        <Text style={{ padding: 14, color: theme.colors.primary }}>Open terminal for private input</Text>
      </Pressable>}
      {!missingGrid && !sensitive && !inputPanelHidden && (
        <>
          <TmuxKeyBar
            onSendKey={(key) => void sendKeys(key)}
            onSendCommand={(command) => void sendKeys(command, true)}
            content={content}
            extraButtons={[
              { key: "terminal", label: "Terminal", onPress: () => router.replace("/tmux-pane-xterm") },
              {
                key: "continue",
                icon: Play,
                label: "Continue",
                onPress: () => void sendKeys("continue", true),
                testID: "tmux-continue-button",
              },
            ]}
            testIDPrefix="tmux"
          />
          {!showHistory && slashCommands.length > 0 && (
            <ScrollView keyboardShouldPersistTaps="handled" style={[styles.slashDropdown, { backgroundColor: theme.colors.surface0, borderColor: theme.colors.border }]}>
              {slashCommands.map((cmd) => (
                <Pressable
                  key={cmd.command}
                  testID={`slash-command-${cmd.label}`}
                  onPress={() => fillInput(cmd.command + " " + (prefixDraft ? inputText : ""))}
                  style={({ pressed }) => [
                    styles.slashItem,
                    pressed ? { backgroundColor: theme.colors.surface1 } : null,
                  ]}
                >
                  <Text style={[styles.slashItemText, { color: theme.colors.foreground }]}>
                    {cmd.command}
                  </Text>
                </Pressable>
              ))}
            </ScrollView>
          )}
          {showHistory ? (
            <ScrollView keyboardShouldPersistTaps="handled" style={[styles.slashDropdown, { backgroundColor: theme.colors.surface0, borderColor: theme.colors.border }]}>
              {!inputHistory.length && !commandHistory.length && (
                <Text style={styles.historyMessage}>
                  {historyLoading ? "Loading history…" : historyError || "No history on this host"}
                </Text>
              )}
              {inputHistory.map((entry) => (
                <Pressable
                  key={`input-${entry.text}`}
                  testID={`history-input-${entry.text}`}
                  onPress={() => fillInput(entry.text)}
                  style={({ pressed }) => [
                    styles.slashItem,
                    pressed ? { backgroundColor: theme.colors.surface1 } : null,
                  ]}
                >
                  <View style={styles.historyItemRow}>
                    <Text style={[styles.historyCountBadge, { color: theme.colors.background, backgroundColor: theme.colors.primary }]}>
                      {entry.count}×
                    </Text>
                    <Text style={[styles.slashItemText, { color: theme.colors.foreground }]} numberOfLines={1}>
                      {entry.text}
                    </Text>
                  </View>
                </Pressable>
              ))}
              {commandHistory.map((entry) => (
                <Pressable
                  key={entry.launchCmd}
                  testID={`history-cmd-${entry.launchCmd}`}
                  onPress={() => fillInput(entry.launchCmd)}
                  style={({ pressed }) => [
                    styles.slashItem,
                    pressed ? { backgroundColor: theme.colors.surface1 } : null,
                  ]}
                >
                  <View style={styles.historyItemRow}>
                    <Text style={[styles.historyAgentBadge, { color: theme.colors.primary }]}>
                      {entry.agentName}
                    </Text>
                    <Text style={[styles.slashItemText, { color: theme.colors.foreground }]} numberOfLines={1}>
                      {entry.launchCmd}
                    </Text>
                  </View>
                </Pressable>
              ))}
            </ScrollView>
          ) : null}
          <AssistantPanel ai={ai} />
          <View style={styles.inputRow} testID="tmux-composer">
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Command history"
              accessibilityState={{ expanded: showHistory }}
              testID="history-key-button"
              onPress={() => setShowHistory((prev) => !prev)}
              style={({ pressed }) => [styles.inputAction, (pressed || showHistory) && styles.activeAction]}
            >
              <Clock size={19} color={showHistory ? theme.colors.primary : theme.colors.foregroundMuted} />
            </Pressable>
            <View style={styles.editor}>
              {slashAvailable && (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Slash commands"
                  testID="tmux-slash-menu"
                  style={({ pressed }) => [styles.inputAction, pressed && styles.activeAction]}
                  onPress={openCommands}
                >
                  <Text style={styles.slashIcon}>/</Text>
                </Pressable>
              )}
              <TextInput
                ref={inputRef}
                style={styles.inputField}
                placeholder={ai.placeholder}
                placeholderTextColor={theme.colors.foregroundMuted}
                value={inputText}
                onChangeText={changeInput}
                onSubmitEditing={ai.submit}
                accessibilityLabel="Command"
                autoCorrect={false}
                autoCapitalize="none"
                submitBehavior="submit"
                returnKeyType="send"
              />
            </View>
            <AssistantButton ai={ai} />
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Send command"
              accessibilityState={{ disabled, busy: sending }}
              disabled={disabled}
              testID="send-button"
              onPress={submit}
              style={({ pressed }) => [
                styles.sendButton, disabled && !showReceipt && styles.sendDisabled,
                pressed && { opacity: 0.75 },
              ]}
            >
              {showReceipt ? (
                <View testID="tmux-delivery" accessible accessibilityLiveRegion="polite"
                  accessibilityLabel={sending ? "Sending" : "Delivered to tmux"}>
                  {sending ? <ActivityIndicator size="small" color={theme.colors.background} />
                    : <Check size={20} color={theme.colors.background} />}
                </View>
              ) : (
                <Send size={18} color={disabled ? theme.colors.foregroundMuted : theme.colors.background} />
              )}
            </Pressable>
          </View>
        </>
      )}
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create((theme) => ({
  container: {
    flex: 1,
    backgroundColor: theme.colors.background,
  },
  readerBar: { flexDirection: "row", borderTopWidth: 1, borderColor: theme.colors.border, alignItems: "center" },
  readerAction: { flex: 1, minHeight: 48, justifyContent: "center", alignItems: "center" },
  readerText: { color: theme.colors.primary, fontWeight: "600", fontSize: 14 },
  readerNote: { flex: 1, color: theme.colors.foregroundMuted, textAlign: "center" },
  centerContent: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    padding: 24,
  },
  emptyText: {
    color: theme.colors.foregroundMuted,
    fontSize: 14,
  },
  inputRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingLeft: 4, paddingRight: 12, paddingVertical: 8, gap: 5,
    borderTopWidth: 1, borderTopColor: theme.colors.border,
  },
  editor: {
    flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center",
    borderWidth: 1, borderColor: theme.colors.border, borderRadius: 14,
    backgroundColor: theme.colors.surface1,
  },
  inputAction: { width: 44, height: 46, alignItems: "center", justifyContent: "center", borderRadius: 12 },
  activeAction: { backgroundColor: theme.colors.surface2 },
  slashIcon: { fontSize: 21, color: theme.colors.foregroundMuted, fontWeight: "500" },
  inputField: {
    flex: 1, minWidth: 0, height: 46, paddingHorizontal: 6, fontSize: 14, color: theme.colors.foreground,
  },
  sendButton: {
    width: 48, height: 48, borderRadius: 14, alignItems: "center", justifyContent: "center",
    backgroundColor: theme.colors.primary,
  },
  sendDisabled: { backgroundColor: theme.colors.surface1 },
  historyMessage: { textAlign: "center", fontSize: 13, color: theme.colors.foregroundMuted, padding: 16 },
  slashDropdown: {
    flexGrow: 0,
    maxHeight: "30%",
    borderTopWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 4,
  },
  slashItem: {
    minHeight: 48,
    justifyContent: "center",
    paddingHorizontal: 8,
    paddingVertical: 6,
    borderRadius: 4,
  },
  slashItemText: {
    fontFamily: "monospace",
    fontSize: 13,
  },
  historyItemRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  historyAgentBadge: {
    fontSize: 11,
    fontWeight: "600",
    minWidth: 50,
  },
  historyCountBadge: {
    fontSize: 11,
    fontWeight: "600",
    minWidth: 32,
    textAlign: "center",
    borderRadius: 4,
    paddingHorizontal: 4,
    paddingVertical: 1,
    overflow: "hidden",
  },
}));
