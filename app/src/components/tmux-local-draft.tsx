import React, { useCallback } from "react";
import { TextInput } from "react-native";
import { useUnistyles } from "react-native-unistyles";
import { useInputSeed } from "@/hooks/use-tmux-entry";
import { useTmuxRecoveryStore } from "@/stores/tmux-recovery-store";
import { tmuxText as t } from "@/utils/tmux-text";

// Shares the live editor's pane-specific draft, but has no terminal writer.
export function LocalPaneDraft({ draftKey }: { draftKey: string }) {
  const { theme } = useUnistyles();
  const text = useTmuxRecoveryStore(state => state.drafts[draftKey]?.text ?? "");
  const change = useCallback((value: string) => {
    useTmuxRecoveryStore.getState().update(draftKey, { text: value });
  }, [draftKey]);
  useInputSeed(change);
  return <TextInput key={draftKey} testID="tmux-recovery-draft" multiline autoCapitalize="none" autoCorrect={false}
    accessibilityLabel={t("本地草稿", "Local draft")} placeholder={t("编辑草稿，恢复后手动发送", "Draft locally and send after reconnecting")}
    placeholderTextColor={theme.colors.foregroundMuted}
    style={{ alignSelf: "stretch", minHeight: 88, maxHeight: 168, borderRadius: 10, borderWidth: 1,
      padding: 12, color: theme.colors.foreground, borderColor: theme.colors.border, textAlignVertical: "top" }}
    value={text} onChangeText={change} />;
}
