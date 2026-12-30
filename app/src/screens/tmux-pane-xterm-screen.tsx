import { useInputSeed } from "@/hooks/use-tmux-entry";
import { TmuxLiveConsole, terminalDomProps } from "./tmux-live-console";
import type { TmuxCapturePaneResult } from "@/hooks/use-tmux-capture-pane";
import type { TmuxAgentOrPane } from "@/stores/tmux-agent-store";
import { AssistantButton, AssistantPanel } from "@/components/tmux-assistant";
import { useTmuxAssistant } from "@/hooks/use-tmux-assistant";
import React, { useCallback, useMemo, useRef, useState } from "react";
import {
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  type TextInputInstance,
  View,
} from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import { Send, ChevronDown, ChevronUp, ArrowDownToLine, Play } from "lucide-react-native";
import { BackHeader } from "@/components/headers/back-header";
import { ErrorBoundary } from "@/components/error-boundary";
import TerminalEmulator, { type TerminalEmulatorHandle } from "@/components/terminal-emulator";
import { TmuxKeyBar } from "@/components/tmux-key-bar";
import { TmuxPaneLoading } from "@/components/tmux-pane-loading";
import { filterSlashCommands } from "@/constants/agent-commands";
import { useTmuxCapturePane } from "@/hooks/use-tmux-capture-pane";
import { paneKey } from "@/stores/tmux-recovery-store";
import { useTmuxAgentStore } from "@/stores/tmux-agent-store";
import { useTmuxBack } from "@/hooks/use-tmux-back";
import { useTmuxPaneInput } from "@/hooks/use-tmux-pane-input";
import { TmuxSendFeedback } from "@/components/tmux-send-feedback";
import { toXtermTheme } from "@/utils/to-xterm-theme";

export function TmuxPaneXtermScreen() {
  return (
    <ErrorBoundary fallbackLabel="Tmux xterm pane encountered an error">
      <TmuxPaneXtermScreenInner />
    </ErrorBoundary>
  );
}

function TmuxPaneXtermScreenInner() {
  const agent = useTmuxAgentStore((s) => s.selectedAgent);
  const capture = useTmuxCapturePane(agent?.serverId ?? "", agent?.paneId ?? "", Boolean(agent),
    undefined, agent ? paneKey(agent) : undefined);
  if (agent && capture.cursor && capture.paneCols) {
    return <TmuxLiveConsole key={paneKey(agent)} agent={agent} capture={capture}
      cursor={capture.cursor} cols={capture.paneCols} />;
  }
  if (agent && (capture.isLoading || capture.error || capture.supportsGrid)) {
    return <View style={styles.container}>
      <BackHeader title="Tmux Pane" />
      <Pressable style={styles.centerContent} onPress={capture.refetch}>
        <Text style={styles.emptyText}>{capture.isLoading ? "Loading pane…" : capture.error || "Grid unavailable · tap to retry"}</Text>
      </Pressable>
    </View>;
  }
  return <LegacyPane agent={agent} capture={capture} />;
}

// Hosts without physical cursor coordinates keep the docked editor.
function LegacyPane({ agent, capture }: { agent: TmuxAgentOrPane | null; capture: TmuxCapturePaneResult }) {
  const { theme } = useUnistyles();
  const terminalRef = useRef<TerminalEmulatorHandle>(null);
  const [inputPanelHidden, setInputPanelHidden] = useState(false);
  const [focusRequestToken, setFocusRequestToken] = useState(0);
  const [viewMode, setViewMode] = useState<"fit" | "original">("fit");
  const inputRef = useRef<TextInputInstance>(null);
  const agentName = agent && "agentName" in agent ? agent.agentName : undefined;
  // Always fetch the pane's native-width content (omit cols) so the full tmux
  // grid is rendered — never a lossy rewrapped approximation. paneCols drives
  // forceCols so xterm renders at the pane's native column count in both modes.
  const {
    content,
    isLoading,
    isLoadingMore,
    error,
    refetch,
    loadMoreHistory,
    hasMoreHistory,
    autoRefresh,
    setAutoRefresh,
    paneCols,
  } = capture;

  const { inputText, setInputText, sendKeys, submit, draft, dismiss, disabled } = useTmuxPaneInput(agent, refetch);
  useInputSeed(setInputText);
  const ai = useTmuxAssistant(agent, draft, content ?? "", refetch, setInputText, submit);
  const [prefixDraft, setPrefixDraft] = useState(false);
  const [hiddenSlash, setHiddenSlash] = useState<string | null>(null);
  const slashCommands = useMemo(
    () => hiddenSlash === inputText ? [] : filterSlashCommands(agentName ?? "", prefixDraft ? "/" : inputText),
    [agentName, inputText, hiddenSlash, prefixDraft],
  );

  function openCommands() {
    setHiddenSlash(null);
    setPrefixDraft(Boolean(inputText && !filterSlashCommands(agentName ?? "", inputText).length));
    if (!inputText) setInputText("/");
    inputRef.current?.focus();
  }
  function changeInput(value: string) {
    setPrefixDraft(false);
    setHiddenSlash(null);
    setInputText(value);
  }

  const forcedCols = paneCols ?? undefined;

  const xtermTheme = useMemo(() => toXtermTheme(theme.colors.terminal), [theme.colors.terminal]);

  const streamKey = useMemo(
    () => (agent ? `tmux-xterm:${agent.serverId}:${agent.paneId}` : "tmux-xterm:none"),
    [agent],
  );

  const handleTerminalInput = useCallback(
    (data: string) => {
      void sendKeys(data, false, "raw");
    },
    [sendKeys],
  );

  useTmuxBack(slashCommands.length ? () => setHiddenSlash(inputText) : undefined);

  const title = agent && "agentName" in agent ? agent.agentName : agent?.currentCmd ?? "Tmux Pane";

  const autoRefreshToggle = (
    <Pressable
      accessibilityRole="switch"
      accessibilityLabel="Automatically refresh pane"
      accessibilityState={{ checked: autoRefresh }}
      onPress={() => setAutoRefresh(!autoRefresh)}
      style={({ pressed }) => [styles.toggleButton, pressed ? { opacity: 0.7 } : null]}
    >
      <Text
        style={[
          styles.toggleText,
          { color: autoRefresh ? theme.colors.primary : theme.colors.foregroundMuted },
        ]}
      >
        Auto
      </Text>
      <View
        style={[
          styles.toggleIndicator,
          {
            backgroundColor: autoRefresh ? theme.colors.primary : theme.colors.surface1,
            borderColor: autoRefresh ? theme.colors.primary : theme.colors.border,
          },
        ]}
      >
        <View
          style={[
            styles.toggleKnob,
            {
              backgroundColor: theme.colors.background,
              transform: [{ translateX: autoRefresh ? 12 : 0 }],
            },
          ]}
        />
      </View>
    </Pressable>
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
      <BackHeader
        title={title}
        titleAccessory={
          <Text style={styles.subtitleText}>
            {agent.sessionName} / {agent.windowName}
          </Text>
        }
        rightContent={
          <View style={styles.headerRightRow}>
            {autoRefreshToggle}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={inputPanelHidden ? "Show input" : "Hide input"}
              testID="tmux-xterm-hide-input-button"
              onPress={() => setInputPanelHidden((prev) => !prev)}
              style={({ pressed }) => [
                styles.iconButton,
                inputPanelHidden ? { backgroundColor: theme.colors.primary } : null,
                pressed ? { opacity: 0.7 } : null,
              ]}
            >
              {inputPanelHidden ? (
                <ChevronUp size={16} color={theme.colors.background} />
              ) : (
                <ChevronDown size={16} color={theme.colors.foregroundMuted} />
              )}
            </Pressable>
          </View>
        }
      />

      <View style={styles.terminalContainer}>
        <TerminalEmulator
          ref={terminalRef}
          dom={terminalDomProps}
          // Keep streamKey stable across Fit/1:1 toggles: changing it remounts
          // the whole xterm runtime, and the replaying snapshot effect skips
          // unchanged content — leaving the fresh terminal blank. The runtime
          // switches modes in place via setFitToWidth/setForceCols.
          streamKey={streamKey}
          testId="tmux-xterm-surface"
          xtermTheme={xtermTheme}
          convertEol
          snapshotText={content}
          onInput={handleTerminalInput}
          focusRequestToken={focusRequestToken}
          forceCols={forcedCols}
          fitToWidth={viewMode === "fit"}
          allowHorizontalScroll={viewMode === "original"}
        />
        {isLoading && !content ? (
          <View style={styles.loadingOverlay} pointerEvents="none">
            <TmuxPaneLoading color={theme.colors.terminal.foreground} />
          </View>
        ) : null}
        {error && !content ? (
          <View style={styles.errorOverlay} pointerEvents="none">
            <Text style={styles.errorText}>{error}</Text>
          </View>
        ) : null}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Jump to latest output"
          testID="tmux-xterm-scroll-to-bottom"
          onPress={() => terminalRef.current?.scrollToBottom()}
          style={({ pressed }) => [
            styles.scrollToBottomButton,
            { backgroundColor: theme.colors.foreground },
            pressed ? { opacity: 0.35 } : null,
          ]}
        >
          <ArrowDownToLine size={18} color={theme.colors.background} />
        </Pressable>
      </View>

      <TmuxSendFeedback draft={draft} dismiss={dismiss} />
      {!inputPanelHidden && (
        <>
          <TmuxKeyBar
            onSendKey={(key) => void sendKeys(key, false)}
            onSendCommand={(cmd) => void sendKeys(cmd, true)}
            onRequestSlashMenu={openCommands}
            content={content}
            extraButtons={[
              {
                key: "continue",
                icon: Play,
                onPress: () => void sendKeys("continue", true),
                testID: "tmux-xterm-continue-button",
              },
              {
                key: "width",
                label: viewMode === "fit" ? "1:1" : "Fit",
                onPress: () => setViewMode((prev) => (prev === "fit" ? "original" : "fit")),
                variant: viewMode === "original" ? "active" : "default",
                testID: "tmux-xterm-width-toggle-button",
              },
              {
                key: "refresh",
                label: "Refresh",
                onPress: () => void refetch(),
                testID: "tmux-xterm-refresh-button",
              },
              {
                key: "history",
                label: isLoadingMore ? "Loading..." : "History",
                onPress: () => loadMoreHistory(),
                disabled: !hasMoreHistory || isLoadingMore,
                testID: "tmux-xterm-load-more-button",
              },
            ]}
            testIDPrefix="tmux-xterm"
          />

          {slashCommands.length > 0 && (
            <ScrollView keyboardShouldPersistTaps="handled" style={[styles.slashDropdown, { backgroundColor: theme.colors.surface0, borderColor: theme.colors.border }]}>
              {slashCommands.map((cmd) => (
                <Pressable
                  key={cmd.command}
                  testID={`slash-command-${cmd.label}`}
                  onPress={() => {
                    changeInput(cmd.command + " " + (prefixDraft ? inputText : ""));
                    inputRef.current?.focus();
                  }}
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

          <AssistantPanel ai={ai} />
          <View style={styles.inputRow}>
            <TextInput
              ref={inputRef}
              testID="tmux-xterm-input"
              style={[
                styles.inputField,
                { color: theme.colors.foreground, borderColor: theme.colors.border },
              ]}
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
            <AssistantButton ai={ai} />
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Send command"
              disabled={disabled}
              testID="tmux-xterm-send-button"
              onPress={submit}
              style={[styles.sendButton, disabled && { opacity: 0.55 }, { backgroundColor: theme.colors.primary }]}
            >
              <Send size={16} color={theme.colors.background} />
            </Pressable>
          </View>
        </>
      )}

      {inputPanelHidden && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={inputPanelHidden ? "Show input" : "Hide input"}
          testID="tmux-xterm-show-input-button"
          onPress={() => {
            setInputPanelHidden(false);
            setFocusRequestToken((t) => t + 1);
          }}
          style={({ pressed }) => [
            styles.floatingShowButton,
            pressed ? { opacity: 0.7 } : null,
          ]}
        >
          <ChevronUp size={20} color={theme.colors.background} />
        </Pressable>
      )}
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create((theme) => ({
  container: {
    flex: 1,
    backgroundColor: theme.colors.background,
  },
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
  subtitleText: {
    color: theme.colors.foregroundMuted,
    fontSize: 12,
  },
  terminalContainer: {
    flex: 1,
    minHeight: 0,
    position: "relative",
  },
  scrollToBottomButton: {
    position: "absolute",
    bottom: 12,
    right: 12,
    width: 48,
    height: 48,
    borderRadius: 24,
    alignItems: "center",
    justifyContent: "center",
    opacity: 0.55,
  },
  loadingOverlay: {
    ...StyleSheet.absoluteFillObject,
    alignItems: "center",
    justifyContent: "center",
  },
  errorOverlay: {
    ...StyleSheet.absoluteFillObject,
    alignItems: "center",
    justifyContent: "center",
    padding: 24,
    backgroundColor: theme.colors.background,
  },
  errorText: {
    color: theme.colors.destructive,
    fontSize: 14,
    textAlign: "center",
  },
  headerRightRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  toggleButton: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  toggleText: {
    fontSize: 12,
    fontWeight: "600",
  },
  toggleIndicator: {
    width: 28,
    height: 16,
    borderRadius: 8,
    borderWidth: 1,
    justifyContent: "center",
    paddingHorizontal: 2,
  },
  toggleKnob: {
    width: 12,
    height: 12,
    borderRadius: 6,
  },
  iconButton: {
    minHeight: 48,
    minWidth: 48,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 6,
    paddingVertical: 4,
    borderRadius: 6,
  },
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
  inputRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 12,
    paddingVertical: 8,
    gap: 8,
    borderTopWidth: 1,
    borderTopColor: theme.colors.border,
  },
  inputField: {
    flex: 1,
    height: 48,
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 12,
    fontSize: 14,
  },
  sendButton: {
    width: 48,
    height: 48,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
  },
  floatingShowButton: {
    position: "absolute",
    bottom: 16,
    right: 16,
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: theme.colors.primary,
    alignItems: "center",
    justifyContent: "center",
    elevation: 4,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.25,
    shadowRadius: 4,
  },
}));
