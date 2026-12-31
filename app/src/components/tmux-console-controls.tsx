import React, { useMemo } from "react";
import { Pressable, ScrollView, Text, View, useWindowDimensions } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import {
  BookOpen, ChevronLeft, ChevronsUp, History, Keyboard, KeyboardOff, Pause, Play, RefreshCw,
  Send, Slash, SlidersHorizontal, Sparkles, SquarePen, SquareTerminal, Wrench, type LucideIcon,
} from "lucide-react-native";
import { router } from "expo-router";
import { filterSlashCommands } from "@/constants/agent-commands";
import { ConsoleHistory } from "@/components/tmux-inline-editor";
import type { TmuxEntry } from "@/hooks/use-tmux-entry";
import { parseContextOptions } from "@/utils/tmux-option-parser";
import { tmuxText as t } from "@/utils/tmux-text";

type ActionProps = {
  icon: LucideIcon;
  label: string;
  onPress: () => void;
  name?: string;
  hint?: string;
  testID?: string;
  disabled?: boolean;
  active?: boolean;
  onLongPress?: () => void;
};

function Action({ icon: Icon, label, hint, name, active, ...props }: ActionProps) {
  const { theme: { colors } } = useUnistyles();
  const color = active ? colors.primaryForeground : colors.foreground;
  return <Pressable {...props} accessibilityRole="button" accessibilityLabel={name ?? label}
    accessibilityHint={hint} accessibilityState={{ selected: active, disabled: props.disabled }}
    style={({ pressed }) => [hint ? styles.tool : styles.tab, active && styles.selected,
      pressed && styles.pressed, props.disabled && styles.disabled]}>
    <Icon size={hint ? 18 : 19} color={color} strokeWidth={1.9} />
    <View style={hint ? styles.description : undefined}>
      <Text style={[hint ? styles.title : styles.caption, { color }]}>{label}</Text>
      {hint && <Text style={styles.detail}>{hint}</Text>}
    </View>
  </Pressable>;
}

const cursorKeys = [["Left", "←"], ["Up", "↑"], ["Down", "↓"], ["Right", "→"], ["Home", "Home"]];
const specialKeys = [["Escape", "Esc"], ["Tab", "Tab"], ["BTab", "Shift+Tab"], ["Enter", t("回车", "Enter")]];
const digits = ["1", "2", "3", "4"];

function Keys({ entry }: { entry: TmuxEntry }) {
  const content = entry.sensitive ? "" : entry.capture.content;
  const options = useMemo(() => parseContextOptions(content), [content]);
  function key(value: string, label: string, option = false) {
    return <Pressable key={value} testID={"tmux-xterm-" + (option ? "option-" : "key-") + value}
      accessibilityRole="button" accessibilityLabel={option ? label : t("发送按键 " + label, value)}
      disabled={entry.blocked} onPress={() => void entry.input.sendKeys(value)}
      style={({ pressed }) => [styles.key, value === "C-c" && styles.stop, option && styles.option, pressed && styles.pressed]}>
      <Text style={[styles.title, value === "C-c" && styles.interrupt]}>{label}</Text>
    </Pressable>;
  }
  return <View style={styles.keys}>
    <Text style={styles.detail}>{t("按键立即发到主机 · 方向键移动光标或切换选项", "Keys are sent directly to the terminal")}</Text>
    {options.length > 0 && <View style={styles.choices}>
      {options.map(({ digit, label }) => key(digit, digit + "  " + label, true))}
    </View>}
    <View style={styles.line}>{cursorKeys.map(([value, label]) => key(value, label))}</View>
    <View style={styles.line}>{specialKeys.map(([value, label]) => key(value, label))}</View>
    <View style={styles.line}>
      {!options.length && digits.map((digit) => key(digit, digit))}
      {key("C-c", t("中断 Ctrl+C", "Stop Ctrl+C"))}
    </View>
  </View>;
}

function agentActions(entry: TmuxEntry) {
  const program = entry.grid.cursor.program;
  const name = entry.agentName?.toLowerCase();
  // Agent identity can outlive the process in a pane. A launcher like node
  // can offer draft commands, but only an exact match gets one-tap submission.
  return {
    slashMenu: name && (program === name || program === entry.agent.currentCmd) &&
      filterSlashCommands(name, "/").length > 0,
    sendContinue: !!name && name === program,
  };
}

function Tools({ entry, settings }: { entry: TmuxEntry; settings: () => void }) {
  const { capture, input, ai } = entry;
  const write = !entry.sensitive && !entry.blocked;
  const { slashMenu, sendContinue } = agentActions(entry);
  function slash() {
    entry.open("compose");
    if (input.inputText) entry.setPrefix(input.inputText);
    else input.setInputText("/");
  }
  return <View style={styles.tools}>
    <Action icon={BookOpen} label={t("阅读与复制", "Read & copy")} hint={t("切换到文本视图", "Open the text view")}
      onPress={() => router.replace({ pathname: "/tmux-pane", params: { view: "read" } })} />
    <Action icon={capture.autoRefresh ? Pause : Play}
      label={capture.autoRefresh ? t("暂停刷新", "Pause refresh") : t("恢复刷新", "Resume refresh")}
      hint={capture.autoRefresh ? t("不影响主机运行", "Keep the host running") : t("继续显示实时输出", "Follow live output")}
      onPress={() => capture.setAutoRefresh(!capture.autoRefresh)} />
    {(!capture.autoRefresh || capture.error) && <Action icon={RefreshCw} label={t("刷新一次", "Refresh once")}
      hint={t("获取当前画面", "Fetch the current screen")} onPress={capture.refetch} />}
    {capture.hasMoreHistory && <Action icon={ChevronsUp} label={t("加载更早输出", "Load earlier output")}
      hint={capture.isLoadingMore ? t("正在加载…", "Loading…") : t("读取 tmux 滚动记录", "Read tmux scrollback")}
      onPress={capture.loadMoreHistory} disabled={capture.isLoadingMore} />}
    {write && <Action icon={History} label={t("输入历史", "Input history")} hint={t("选一条填入草稿", "Reuse a past command")}
      onPress={() => entry.showHistory(true)} />}
    {write && slashMenu && <Action icon={Slash} label={t("斜杠命令", "Slash commands")} testID="tmux-xterm-slash-menu"
      hint={t("编辑后再发送", "Edit before sending")} onPress={slash} />}
    {write && !ai.hidden && <Action icon={SlidersHorizontal} label={t("AI 设置", "AI settings")}
      hint={t("选择模型和执行方式", "Model and permissions")} onPress={settings} />}
    {write && sendContinue && <Action icon={Send} label={t("发送 continue", "Send continue")}
      hint={t("立即发送并回车", "Send and press Enter")} onPress={() => void input.sendKeys("continue", true)} />}
  </View>;
}

function assistantLabel(entry: TmuxEntry) {
  if (entry.ai.active || !entry.input.inputText.trim()) return t("AI 助手", "AI");
  return entry.ai.prefs.mode === "auto" ? t("AI 执行", "AI run") : t("AI 分析", "Ask AI");
}

function Bar({ entry, settings }: { entry: TmuxEntry; settings: () => void }) {
  const { ai, mode, editing, blocked, sensitive, input, panel } = entry;
  const selected = (name: string) => !panel && mode === name;
  function toggle(next: "keys" | "tools") {
    entry.showHistory(false);
    entry.setPanel(panel === next ? null : next);
  }
  function plan() {
    if (ai.active) { ai.setPanel("none"); return; }
    if (!input.inputText.trim()) { entry.open("ai"); return; }
    void ai.start();
    entry.hide();
  }
  return <View style={styles.bar}>
    {!sensitive && <Action icon={SquarePen} label={input.inputText ? t("草稿", "Draft") : t("编辑发送", "Compose")}
      name={t("编辑后发送", "Compose")} active={selected("compose")} disabled={blocked}
      onPress={() => entry.open("compose")} />}
    <Action icon={SquareTerminal} label={t("直接输入", "Direct")} name={t("直接输入到终端", "Type directly in terminal")}
      active={selected("terminal")} disabled={blocked} onPress={() => entry.open("terminal")} />
    {!ai.hidden && !sensitive && <Action icon={Sparkles} label={assistantLabel(entry)}
      name={t("AI 终端助手", "AI terminal assistant") + (input.inputText.trim() ? " · " + assistantLabel(entry) : "")}
      active={selected("ai")}
      onPress={plan} onLongPress={settings} disabled={ai.busy || !ai.enabled} />}
    <Action icon={Keyboard} testID="tmux-console-keys" label={t("按键", "Keys")} active={panel === "keys"}
      disabled={blocked} onPress={() => toggle("keys")} />
    <Action icon={Wrench} testID="tmux-console-tools" name={t("终端工具", "Terminal tools")}
      label={t("工具", "Tools")} active={panel === "tools"} onPress={() => toggle("tools")} />
    {editing && <Action icon={KeyboardOff} label={t("收起", "Hide")} name={t("收起键盘", "Hide keyboard")} onPress={entry.hide} />}
  </View>;
}

export function ConsoleControls({ entry }: { entry: TmuxEntry }) {
  const { height } = useWindowDimensions();
  const { theme } = useUnistyles();
  function settings() {
    entry.hide();
    entry.ai.setPanel("options");
  }
  const history = entry.history && !entry.blocked && !entry.sensitive;
  return <>
    {entry.editing && entry.mode === "ai" && !entry.ai.hidden && !entry.panel && (
      <Pressable accessibilityRole="button" accessibilityLabel={t("选择分析模型", "Choose analysis model")}
        style={styles.back} onPress={settings}>
        <SlidersHorizontal size={16} color={theme.colors.foreground} />
        <Text style={styles.title} numberOfLines={1}>{t("模型 · ", "Model · ")}
          {entry.ai.model?.label ?? (entry.ai.prefs.model ? t("选择模型", "Choose model") : t("本地规则", "Local rules"))}
        </Text>
      </Pressable>
    )}
    {history && <>
      <Pressable accessibilityRole="button" onPress={() => entry.showHistory(false)} style={styles.back}>
        <ChevronLeft size={16} color={theme.colors.foreground} />
        <Text style={styles.title}>{t("输入历史 · 选中后填入草稿", "Input history · choose a draft")}</Text>
      </Pressable>
      <ConsoleHistory entry={entry} />
    </>}
    {entry.panel && !history && <ScrollView key={entry.panel} keyboardShouldPersistTaps="always"
      style={[styles.panel, { maxHeight: height * 0.36 }]}>
      {entry.panel === "keys" ? <Keys entry={entry} /> : <Tools entry={entry} settings={settings} />}
    </ScrollView>}
    <Bar entry={entry} settings={settings} />
  </>;
}

const styles = StyleSheet.create((theme) => ({
  bar: { flexDirection: "row", alignItems: "stretch", padding: 5, gap: 3, borderTopWidth: 1,
    borderColor: theme.colors.border, backgroundColor: theme.colors.surface0 },
  tab: { flex: 1, minHeight: 52, gap: 3, borderRadius: 10, justifyContent: "center", alignItems: "center" },
  selected: { backgroundColor: theme.colors.primary },
  caption: { fontSize: 12, fontWeight: "600", textAlign: "center" },
  title: { color: theme.colors.foreground, fontSize: 14, fontWeight: "600" },
  detail: { color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 17 },
  panel: { flexGrow: 0, backgroundColor: theme.colors.surface1, borderTopWidth: 1, borderColor: theme.colors.border },
  tools: { flexDirection: "row", flexWrap: "wrap", paddingHorizontal: 5, paddingVertical: 4 },
  tool: { width: "50%", minHeight: 58, flexDirection: "row", alignItems: "center", gap: 9, paddingHorizontal: 10,
    paddingVertical: 6, borderRadius: 10 },
  description: { flex: 1, gap: 2 },
  keys: { gap: 6, padding: 9 },
  line: { flexDirection: "row", gap: 6 },
  choices: { flexDirection: "row", gap: 6, flexWrap: "wrap" },
  key: { flexGrow: 1, flexBasis: 0, minHeight: 44, justifyContent: "center", alignItems: "center",
    borderRadius: 9, backgroundColor: theme.colors.surface2, paddingHorizontal: 3 },
  option: { flexBasis: "45%" },
  stop: { flexGrow: 1.6 },
  interrupt: { color: theme.colors.destructive, fontSize: 12 },
  back: { flexDirection: "row", alignItems: "center", gap: 5, minHeight: 40, paddingHorizontal: 10 },
  pressed: { opacity: 0.6 },
  disabled: { opacity: 0.42 },
}));
