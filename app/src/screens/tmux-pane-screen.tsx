import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  FlatList,
  KeyboardAvoidingView,
  Platform,
  View,
  Text,
  Pressable,
  ScrollView,
  TextInput,
  type NativeSyntheticEvent,
  type NativeScrollEvent,
  type ListRenderItemInfo,
  type PressableStateCallbackType,
} from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import { Send, Palette, TextSelect, Clock, ChevronDown, ChevronUp, ArrowDownToLine, Play } from "lucide-react-native";
import { BackHeader } from "@/components/headers/back-header";
import { ErrorBoundary } from "@/components/error-boundary";
import { AnsiTextLine } from "@/components/ansi-text-line";
import { TmuxKeyBar } from "@/components/tmux-key-bar";
import { splitSegmentsByLine } from "@/utils/ansi-line-splitter";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useTmuxCapturePane } from "@/hooks/use-tmux-capture-pane";
import { useAggregatedTmuxAgents } from "@/hooks/use-tmux-agents";
import { useAppSettings } from "@/hooks/use-settings";
import { filterSlashCommands } from "@/constants/agent-commands";
import { useTmuxBack } from "@/hooks/use-tmux-back";
import { useTmuxPaneInput } from "@/hooks/use-tmux-pane-input";
import { TmuxSendFeedback } from "@/components/tmux-send-feedback";
import { paneKey, useTmuxRecoveryStore } from "@/stores/tmux-recovery-store";
import { useTmuxAgentStore } from "@/stores/tmux-agent-store";
import { parseAnsi, type AnsiSegment } from "@/utils/ansi-parser";
import { resolveTerminalColors } from "@/utils/resolve-terminal-colors";
import {
  TERMINAL_THEME_PRESETS,
  type TerminalThemeId,
} from "@/styles/terminal-themes";

export function TmuxPaneScreen() {
  return (
    <ErrorBoundary fallbackLabel="Tmux pane encountered an error">
      <TmuxPaneScreenInner />
    </ErrorBoundary>
  );
}

const SCROLL_TOP_THRESHOLD = 20;

function themePickerTriggerStyle({ pressed }: PressableStateCallbackType) {
  return [styles.themePickerTrigger, pressed && { opacity: 0.7 }];
}

function TmuxPaneScreenInner() {
  const { theme } = useUnistyles();
  const { settings, updateSettings } = useAppSettings();
  const agent = useTmuxAgentStore((s) => s.selectedAgent);
  const key = agent ? paneKey(agent) : "";
  const [savedScroll] = useState(() => useTmuxRecoveryStore.getState().drafts[key]?.scroll);
  const paneInputSeed = useTmuxAgentStore((s) => s.paneInputSeed);
  const setPaneInputSeed = useTmuxAgentStore((s) => s.setPaneInputSeed);
  const {
    content,
    isLoading,
    isLoadingMore,
    error,
    refetch,
    hasMoreHistory,
    loadMoreHistory,
    scrollbackLines,
    autoRefresh,
    setAutoRefresh,
  } = useTmuxCapturePane(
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
  const segments = useMemo(
    () => (content ? parseAnsi(content) : null),
    [content],
  );
  const lines = useMemo(
    () => (segments ? splitSegmentsByLine(segments) : []),
    [segments],
  );

  const { inputText, setInputText, sendKeys, submit, draft, dismiss, disabled } = useTmuxPaneInput(agent, refetch);
  const [showHistory, setShowHistory] = useState(false);

  useEffect(() => {
    if (!paneInputSeed) {
      return;
    }
    setInputText(paneInputSeed);
    setPaneInputSeed(null);
  }, [paneInputSeed, setPaneInputSeed, setInputText]);
  const { commandHistory, inputHistory } = useAggregatedTmuxAgents();

  const agentName = agent && "agentName" in agent ? agent.agentName : undefined;
  const paneTitle = agentName ?? (agent && "currentCmd" in agent ? agent.currentCmd : "Tmux Pane");

  const [hiddenSlash, setHiddenSlash] = useState<string | null>(null);
  const slashCommands = useMemo(
    () => hiddenSlash === inputText ? [] : filterSlashCommands(agentName ?? "", inputText),
    [agentName, inputText, hiddenSlash],
  );
  const [loadTimedOut, setLoadTimedOut] = useState(false);
  const [selectMode, setSelectMode] = useState(false);
  const [inputPanelHidden, setInputPanelHidden] = useState(false);
  const preSelectAutoRefreshRef = useRef<boolean | null>(null);
  const flatListRef = useRef<FlatList<AnsiSegment[]>>(null);
  const inputRef = useRef<TextInput>(null);

  const keyExtractor = useCallback((_item: AnsiSegment[], index: number) => String(index), []);

  const renderLine = useCallback(
    ({ item }: ListRenderItemInfo<AnsiSegment[]>) => (
      <AnsiTextLine segments={item} style={{ ...styles.contentText, color: terminalColors.foreground }} terminalColors={terminalColors} selectable={selectMode} />
    ),
    [terminalColors, selectMode],
  );

  useEffect(() => {
    if (isLoading && !content) {
      const id = setTimeout(() => setLoadTimedOut(true), 8000);
      return () => clearTimeout(id);
    }
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reset timeout flag when loading completes
    setLoadTimedOut(false);
  }, [isLoading, content]);

  const isAtBottomRef = useRef(false);
  const [pausedAt, setPausedAt] = useState<string | null>(null);
  const hasNewOutput = pausedAt !== null && pausedAt !== content;
  const hasInitialScrolledRef = useRef(false);

  // Initial scroll to bottom on first content load
  useEffect(() => {
    if (content && !hasInitialScrolledRef.current) {
      const id = setTimeout(() => {
        hasInitialScrolledRef.current = true;
        if (savedScroll) {
          flatListRef.current?.scrollToOffset({ offset: savedScroll.offset, animated: false });
          setPausedAt(content);
        } else {
          flatListRef.current?.scrollToEnd({ animated: false });
          isAtBottomRef.current = true;
        }
      }, 50);
      return () => clearTimeout(id);
    }
  }, [content, savedScroll]);

  // Auto-scroll to bottom when new content arrives and user is already at bottom
  useEffect(() => {
    if (isAtBottomRef.current && autoRefresh && !isLoadingMore && lines.length > 0) {
      const id = setTimeout(() => flatListRef.current?.scrollToEnd({ animated: false }), 50);
      return () => clearTimeout(id);
    }
  }, [lines, autoRefresh, isLoadingMore]);

  const handleScroll = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      if (selectMode) return;
      const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
      isAtBottomRef.current =
        contentOffset.y + layoutMeasurement.height >= contentSize.height - SCROLL_TOP_THRESHOLD;
      const atBottom = isAtBottomRef.current;
      setPausedAt((previous) => atBottom ? null : previous ?? content);
      if (hasInitialScrolledRef.current && !isLoadingMore) {
        const store = useTmuxRecoveryStore.getState();
        if (!atBottom || store.drafts[key]?.scroll) {
          store.update(key, { scroll: atBottom ? null : { offset: Math.max(0, contentOffset.y), lines: scrollbackLines } });
        }
      }
      if (
        contentOffset.y < SCROLL_TOP_THRESHOLD &&
        !isLoadingMore &&
        hasMoreHistory
      ) {
        loadMoreHistory();
      }
    },
    [selectMode, isLoadingMore, hasMoreHistory, loadMoreHistory, content, key, scrollbackLines],
  );

  const toggleSelectMode = useCallback(() => {
    setSelectMode((prev) => {
      if (!prev) {
        preSelectAutoRefreshRef.current = autoRefresh;
        setAutoRefresh(false);
      } else if (preSelectAutoRefreshRef.current !== null) {
        setAutoRefresh(preSelectAutoRefreshRef.current);
        preSelectAutoRefreshRef.current = null;
      }
      return !prev;
    });
  }, [autoRefresh, setAutoRefresh]);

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

  const autoRefreshToggle = (
    <Pressable
      accessibilityRole="switch"
      accessibilityLabel="Automatically refresh pane"
      accessibilityState={{ checked: autoRefresh }}
      onPress={() => setAutoRefresh(!autoRefresh)}
      style={({ pressed }) => [
        styles.toggleButton,
        pressed ? { opacity: 0.7 } : null,
      ]}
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

  const themePicker = (
    <DropdownMenu>
      <DropdownMenuTrigger accessibilityLabel="Terminal theme" style={themePickerTriggerStyle}>
        <Palette size={16} color={theme.colors.foregroundMuted} />
      </DropdownMenuTrigger>
      <DropdownMenuContent side="bottom" align="end" width={180}>
        {(["system", "dark", "light", "bash"] as const).map((id) => {
          const label = id === "system" ? "System" : TERMINAL_THEME_PRESETS[id].label;
          return (
            <DropdownMenuItem
              key={id}
              selected={terminalThemeId === id}
              showSelectedCheck
              onSelect={() => handleTerminalThemeChange(id)}
            >
              {label}
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );

  return (
    <KeyboardAvoidingView
      style={styles.container}
      behavior={Platform.OS === "ios" ? "padding" : "height"}
    >
      <BackHeader
        title={paneTitle}
        titleAccessory={
          <Text style={styles.subtitleText}>
            {agent.sessionName} / {agent.windowName}
          </Text>
        }
        rightContent={
          <View style={styles.headerRightRow}>
            {autoRefreshToggle}
            {themePicker}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={inputPanelHidden ? "Show input" : "Hide input"}
              testID="tmux-hide-input-button"
              onPress={() => setInputPanelHidden((prev) => !prev)}
              style={({ pressed }) => [
                styles.selectToggleButton,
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
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={selectMode ? "Finish selecting text" : "Select text"}
              accessibilityState={{ selected: selectMode }}
              testID="tmux-select-button"
              onPress={toggleSelectMode}
              style={({ pressed }) => [
                styles.selectToggleButton,
                selectMode ? { backgroundColor: theme.colors.primary } : null,
                pressed ? { opacity: 0.7 } : null,
              ]}
            >
              <TextSelect
                size={16}
                color={selectMode ? theme.colors.background : theme.colors.foregroundMuted}
              />
            </Pressable>
          </View>
        }
      />
      <View style={styles.contentWrapper}>
      <FlatList<AnsiSegment[]>
        ref={flatListRef}
        testID="tmux-pane-scroll"
        style={[styles.contentScroll, { backgroundColor: terminalColors.background }]}
        contentContainerStyle={styles.flatListContent}
        data={lines}
        renderItem={renderLine}
        keyExtractor={keyExtractor}
        keyboardShouldPersistTaps="handled"
        scrollEnabled={!selectMode}
        onScroll={handleScroll}
        scrollEventThrottle={400}
        initialNumToRender={40}
        maxToRenderPerBatch={40}
        windowSize={21}
        maintainVisibleContentPosition={{ minIndexForVisible: 0 }}
        ListFooterComponent={
          isLoadingMore ? <Text style={styles.loadingMoreText}>Loading more history...</Text> : null
        }
        ListEmptyComponent={
          isLoading && !loadTimedOut ? (
            <Text style={styles.loadingText}>Capturing pane content...</Text>
          ) : isLoading && loadTimedOut ? (
            <Text style={styles.errorText}>Pane content too large or unavailable</Text>
          ) : error ? (
            <Text style={styles.errorText}>{error}</Text>
          ) : (
            <Text style={[styles.contentText, { color: terminalColors.foreground }]}>(empty pane)</Text>
          )
        }
      />
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Jump to latest output"
        testID="tmux-scroll-to-bottom"
        onPress={() => {
          isAtBottomRef.current = true;
          setPausedAt(null);
          useTmuxRecoveryStore.getState().update(key, { scroll: null });
          flatListRef.current?.scrollToEnd({ animated: false });
        }}
        style={({ pressed }) => [
          styles.scrollToBottomButton,
          { backgroundColor: theme.colors.foreground },
          pressed ? { opacity: 0.35 } : null,
        ]}
      >
        {hasNewOutput && <Text style={{ color: theme.colors.background }}>New output</Text>}
        <ArrowDownToLine size={18} color={theme.colors.background} />
      </Pressable>
      </View>
      <TmuxSendFeedback draft={draft} dismiss={dismiss} />
      {!inputPanelHidden && (
      <>
      <TmuxKeyBar
        onSendKey={(key) => void sendKeys(key)}
        onSendCommand={(command) => void sendKeys(command, true)}
        onRequestSlashMenu={() => { setHiddenSlash(null); setInputText("/"); inputRef.current?.focus(); }}
        content={content}
        extraButtons={[
          {
            key: "continue",
            icon: Play,
            onPress: () => void sendKeys("continue", true),
            testID: "tmux-continue-button",
          },
          ...(!autoRefresh
            ? [
                {
                  key: "refresh",
                  label: "Refresh",
                  onPress: () => refetch(),
                  testID: "tmux-refresh-button",
                },
              ]
            : []),
          ...(commandHistory.length > 0 || inputHistory.length > 0
            ? [
                {
                  key: "history",
                  icon: Clock,
                  onPress: () => setShowHistory((prev) => !prev),
                  variant: (showHistory ? "active" : "default") as "active" | "default",
                  testID: "history-key-button",
                },
              ]
            : []),
        ]}
        testIDPrefix="tmux"
      />
      {!showHistory && slashCommands.length > 0 && (
        <ScrollView keyboardShouldPersistTaps="handled" style={[styles.slashDropdown, { backgroundColor: theme.colors.surface0, borderColor: theme.colors.border }]}>
          {slashCommands.map((cmd) => (
            <Pressable
              key={cmd.command}
              testID={`slash-command-${cmd.label}`}
              onPress={() => setInputText(cmd.command + " ")}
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
      {showHistory && (commandHistory.length > 0 || inputHistory.length > 0) ? (
        <ScrollView keyboardShouldPersistTaps="handled" style={[styles.slashDropdown, { backgroundColor: theme.colors.surface0, borderColor: theme.colors.border }]}>
          {inputHistory.map((entry) => (
            <Pressable
              key={`input-${entry.text}`}
              testID={`history-input-${entry.text}`}
              onPress={() => {
                setInputText(entry.text);
                setShowHistory(false);
              }}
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
              onPress={() => {
                setInputText(entry.launchCmd);
                setShowHistory(false);
              }}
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
      <View style={styles.inputRow}>
        <TextInput
          ref={inputRef}
          style={[
            styles.inputField,
            { color: theme.colors.foreground, borderColor: theme.colors.border },
          ]}
          placeholder="Type a command..."
          placeholderTextColor={theme.colors.foregroundMuted}
          value={inputText}
          onChangeText={(text) => { setHiddenSlash(null); setInputText(text); }}
          onSubmitEditing={submit}
          accessibilityLabel="Command"
          autoCorrect={false}
          autoCapitalize="none"
          submitBehavior="submit"
          returnKeyType="send"
        />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Send command"
          disabled={disabled}
          testID="send-button"
          onPress={submit}
          style={[
            styles.sendButton, disabled && { opacity: 0.55 },
            { backgroundColor: theme.colors.primary },
          ]}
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
          testID="tmux-show-input-button"
          onPress={() => setInputPanelHidden(false)}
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
  contentWrapper: {
    flex: 1,
    position: "relative",
  },
  contentScroll: {
    flex: 1,
    padding: 16,
  },
  scrollToBottomButton: {
    position: "absolute",
    bottom: 12,
    right: 12,
    flexDirection: "row",
    minWidth: 48,
    paddingHorizontal: 10,
    gap: 4,
    height: 48,
    borderRadius: 24,
    alignItems: "center",
    justifyContent: "center",
    opacity: 0.55,
  },
  flatListContent: {
    flexGrow: 1,
  },
  loadingText: {
    color: theme.colors.foregroundMuted,
    fontSize: 14,
    textAlign: "center",
    padding: 24,
  },
  loadingMoreText: {
    color: theme.colors.foregroundMuted,
    fontSize: 12,
    textAlign: "center",
    paddingVertical: 8,
  },
  errorText: {
    color: theme.colors.destructive,
    fontSize: 14,
    textAlign: "center",
    padding: 24,
  },
  contentText: {
    fontFamily: "monospace",
    fontSize: 12,
    lineHeight: 18,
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
  headerRightRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  themePickerTrigger: {
    minWidth: 48,
    minHeight: 48,
    alignItems: "center",
    justifyContent: "center",
    padding: 6,
    borderRadius: 6,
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
  selectToggleButton: {
    minWidth: 48,
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 6,
    paddingVertical: 4,
    borderRadius: 6,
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
