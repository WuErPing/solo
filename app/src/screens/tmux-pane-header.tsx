import React from "react";
import { Pressable, Text, View } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import { ChevronDown, ChevronUp, EllipsisVertical, RefreshCw, TextSelect } from "lucide-react-native";
import { tmuxText as t } from "@/utils/tmux-text";
import { BackHeader } from "@/components/headers/back-header";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuHint, DropdownMenuItem,
  DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { TmuxAgentOrPane } from "@/hooks/use-tmux-agents";
import { TERMINAL_THEME_PRESETS, type TerminalThemeId } from "@/styles/terminal-themes";

interface Props {
  agent: TmuxAgentOrPane;
  terminalTheme: TerminalThemeId;
  setTheme: (theme: TerminalThemeId) => void;
  autoRefresh: boolean;
  toggleAuto: () => void;
  refresh: () => void;
  selectMode: boolean;
  toggleSelect: () => void;
  inputHidden: boolean;
  toggleInput: () => void;
}

export function TmuxPaneHeader({
  agent, terminalTheme, setTheme, autoRefresh, toggleAuto, refresh,
  selectMode, toggleSelect, inputHidden, toggleInput,
}: Props) {
  const { theme: { colors } } = useUnistyles();
  const name = "agentName" in agent ? agent.agentName : agent.currentCmd;
  const InputIcon = inputHidden ? ChevronUp : ChevronDown;
  return (
    <BackHeader
      titleAccessory={
        <View style={styles.titleBlock}>
          <View style={styles.titleRow}>
            <Text maxFontSizeMultiplier={1.25} numberOfLines={1} style={styles.title}>{name === "qodercli" ? "Qoder" : name}</Text>
            <Text maxFontSizeMultiplier={1.25} numberOfLines={1} style={styles.paneId}>{agent.paneId}</Text>
          </View>
          <Text testID="tmux-pane-session" maxFontSizeMultiplier={1.25} numberOfLines={1} ellipsizeMode="middle" style={styles.session}>
            {agent.sessionName}
          </Text>
        </View>
      }
      rightContent={
        <View style={styles.actions}>
          {selectMode ? (
            <Pressable accessibilityRole="button" onPress={toggleSelect} style={styles.control}>
              <Text style={styles.actionLabel}>{t("完成", "Done")}</Text>
            </Pressable>
          ) : (
            <Pressable
              accessibilityRole="switch"
              accessibilityLabel="Automatically refresh pane"
              accessibilityState={{ checked: autoRefresh }}
              testID="tmux-auto-refresh"
              onPress={toggleAuto}
              style={({ pressed }) => [styles.control, pressed && styles.pressed]}
            >
              <Text maxFontSizeMultiplier={1.3} style={styles.actionLabel}>{t("自动刷新", "Auto")}</Text>
              <View style={[styles.track, autoRefresh && styles.trackOn]}>
                <View style={styles.thumb} />
              </View>
            </Pressable>
          )}
          <DropdownMenu>
            <DropdownMenuTrigger
              accessibilityLabel="Pane options"
              testID="tmux-pane-options"
              style={({ pressed, open }) => [styles.control, (pressed || open) && styles.pressed]}
            >
              <EllipsisVertical size={20} color={colors.foreground} />
            </DropdownMenuTrigger>
            <DropdownMenuContent side="bottom" align="end" width={248}>
              <DropdownMenuLabel>{agent.sessionName}</DropdownMenuLabel>
              <DropdownMenuHint>{agent.serverLabel} · {agent.windowName}</DropdownMenuHint>
              <DropdownMenuSeparator />
              {!autoRefresh && !selectMode && (
                <DropdownMenuItem onSelect={refresh} testID="tmux-refresh-button" leading={<RefreshCw size={17} color={colors.foreground} />}>
                  {t("刷新一次", "Refresh")}
                </DropdownMenuItem>
              )}
              <DropdownMenuItem testID="tmux-select-button" onSelect={toggleSelect} leading={<TextSelect size={17} color={colors.foreground} />}>
                {selectMode ? t("结束选择", "Finish selecting text") : t("选择文字", "Select text")}
              </DropdownMenuItem>
              <DropdownMenuItem testID={inputHidden ? "tmux-show-input-button" : "tmux-hide-input-button"}
                onSelect={toggleInput} leading={<InputIcon size={17} color={colors.foreground} />}>
                {inputHidden ? t("显示输入区", "Show input") : t("隐藏输入区", "Hide input")}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuLabel>{t("终端主题", "Terminal theme")}</DropdownMenuLabel>
              {(["system", "dark", "light", "bash"] as const).map((id) => (
                <DropdownMenuItem key={id} selected={terminalTheme === id} showSelectedCheck onSelect={() => setTheme(id)}>
                  {id === "system" ? t("跟随系统", "System") : TERMINAL_THEME_PRESETS[id].label}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        </View>
      }
    />
  );
}

const styles = StyleSheet.create((theme) => ({
  titleBlock: { flex: 1, minWidth: 0, overflow: "hidden", gap: 2 },
  titleRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  title: { flexShrink: 1, fontSize: 16, lineHeight: 20, fontWeight: "600", color: theme.colors.foreground },
  paneId: { fontSize: 12, fontFamily: "monospace", color: theme.colors.foregroundMuted },
  session: { fontSize: 12, lineHeight: 16, color: theme.colors.foregroundMuted },
  actions: { flexDirection: "row", alignItems: "center" },
  control: {
    minWidth: 44, minHeight: 48, alignItems: "center", justifyContent: "center",
    flexDirection: "row", gap: 6, paddingHorizontal: 6, borderRadius: 10,
  },
  pressed: { backgroundColor: theme.colors.surface1 },
  actionLabel: { color: theme.colors.foreground, fontSize: 13, fontWeight: "600" },
  track: {
    width: 30, height: 18, borderRadius: 10, justifyContent: "center",
    paddingHorizontal: 3, backgroundColor: theme.colors.foregroundMuted,
  },
  trackOn: { alignItems: "flex-end", backgroundColor: theme.colors.primary },
  thumb: { width: 12, height: 12, borderRadius: 6, backgroundColor: theme.colors.background },
}));
