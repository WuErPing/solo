import React, { useState } from "react";
import { Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import { filterSlashCommands } from "@/constants/agent-commands";
import { useAggregatedTmuxAgents } from "@/hooks/use-tmux-agents";
import type { TmuxEntry } from "@/hooks/use-tmux-entry";
import type { GridAnchor } from "@/terminal/runtime/tmux-grid";

export function ConsoleKey({ label, action, active, disabled, hold, name, testID }: {
  label: string; action: () => void; active?: boolean; disabled?: boolean; hold?: () => void; name?: string; testID?: string;
}) {
  return <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={name ?? label}
    accessibilityState={{ selected: active, disabled }} onPress={action} disabled={disabled} onLongPress={hold}
    style={({ pressed }) => [styles.key, active && styles.active, (pressed || disabled) && styles.dim]}>
    <Text numberOfLines={1} style={[styles.label, active && styles.selected]}>{label}</Text>
  </Pressable>;
}

export function ConsoleHistory({ entry }: { entry: TmuxEntry }) {
  const { commandHistory, inputHistory, isLoading, error } = useAggregatedTmuxAgents({ serverId: entry.agent.serverId });
  const items = Array.from(new Set([...inputHistory.map((e) => e.text), ...commandHistory.map((e) => e.launchCmd)]));
  return <ScrollView keyboardShouldPersistTaps="handled" style={styles.menu}>
    {!items.length && <Text style={styles.item}>{isLoading ? "Loading…" : error || "No saved commands"}</Text>}
    {items.map((text) => <Pressable key={text} onPress={() => {
      entry.input.setInputText(text);
      entry.open("compose");
    }}><Text style={styles.item} numberOfLines={2}>{text}</Text></Pressable>)}
  </ScrollView>;
}

export function SlashChoices({ entry }: { entry: TmuxEntry }) {
  const { input, agentName, editing, mode } = entry;
  const prefix = entry.prefix === input.inputText ? entry.prefix : null;
  const commands = filterSlashCommands(agentName ?? "", prefix ? "/" : input.inputText);
  if (!commands.length || !editing || mode !== "compose") return null;
  return <ScrollView keyboardShouldPersistTaps="handled" style={styles.menu}>
    {commands.map(({ command }) => <Pressable key={command} onPress={() => {
      input.setInputText(command + " " + (prefix ?? ""));
      entry.setPrefix(null);
      entry.editor.current?.focus();
    }}><Text style={styles.item}>{command}</Text></Pressable>)}
  </ScrollView>;
}

export function editorPosition(anchor: GridAnchor | null, width: number, height: number, box: number) {
  if (!anchor || width - anchor.x < 196 || anchor.y > height || height < box) {
    return { left: 6, bottom: 4, right: 6 };
  }
  const top = Math.max(0, Math.min(height - box - 4, anchor.y - (box - anchor.height) / 2));
  return { left: Math.max(3, anchor.x - 6), top, right: 6 };
}

export function InlineEditor({ entry, anchor, width, height }: {
  entry: TmuxEntry; anchor: GridAnchor | null; width: number; height: number;
}) {
  const { theme } = useUnistyles();
  const [measured, setMeasured] = useState(40);
  const { mode, input, ai, editor } = entry;
  const plan = mode === "ai";
  const box = Math.max(48, Math.min(150, measured + 6, height * 0.55));
  function send() {
    if (plan) {
      void ai.start();
      entry.hide();
    } else input.submit();
  }
  return <View testID="tmux-inline-editor" style={[styles.editor, editorPosition(anchor, width, height, box), { height: box }]}>
    <TextInput ref={editor} testID="tmux-xterm-input" accessibilityLabel={plan ? "AI instruction" : "Command"}
      autoFocus multiline submitBehavior="newline" autoCorrect={false} autoCapitalize="none"
      placeholder={plan ? "Describe a goal…" : "Write a message…"} placeholderTextColor={theme.colors.foregroundMuted}
      value={input.inputText} onChangeText={input.setInputText}
      onContentSizeChange={(event) => setMeasured(Math.ceil(event.nativeEvent.contentSize.height))}
      style={styles.field} />
    <ConsoleKey name={plan ? "Analyze with AI" : "Send command"} label={plan ? "✦ AI" : "➤"}
      disabled={input.disabled || (plan && (ai.busy || ai.active || !ai.enabled))}
      active action={send} />
  </View>;
}

const styles = StyleSheet.create((theme) => ({
  editor: { position: "absolute", zIndex: 4, flexDirection: "row", alignItems: "center", borderRadius: 12,
    paddingHorizontal: 4, borderWidth: 1, borderColor: theme.colors.primary, backgroundColor: theme.colors.surface1 },
  field: { flex: 1, minWidth: 0, fontSize: 16, lineHeight: 21, color: theme.colors.foreground,
    paddingHorizontal: 4, paddingVertical: 6, maxHeight: "100%" },
  key: { minWidth: 35, minHeight: 38, justifyContent: "center", alignItems: "center", paddingHorizontal: 9, borderRadius: 10 },
  active: { backgroundColor: theme.colors.primary },
  label: { color: theme.colors.foreground, fontWeight: "600", fontSize: 13 },
  selected: { color: theme.colors.background },
  dim: { opacity: 0.5 },
  menu: { flexGrow: 0, maxHeight: 130, backgroundColor: theme.colors.surface1 },
  item: { color: theme.colors.foreground, paddingHorizontal: 14, paddingVertical: 10 },
}));
