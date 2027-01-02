import React, { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { useUnistyles } from "react-native-unistyles";
import { router } from "expo-router";
import { tmuxText as t } from "@/utils/tmux-text";
import type { PaneDraft } from "@/stores/tmux-recovery-store";

export function PaneAction({ label, onPress }: { label: string; onPress: () => void }) {
  const { theme } = useUnistyles();
  return (
    <Pressable accessibilityRole="button" onPress={onPress}
      style={({ pressed }) => ({ minHeight: 48, paddingHorizontal: 10, justifyContent: "center", opacity: pressed ? 0.65 : 1 })}>
      <Text style={{ color: theme.colors.primary, fontWeight: "600" }}>{label}</Text>
    </Pressable>
  );
}

export function PaneRecoveryActions({ text }: { text: string }) {
  const [copied, setCopied] = useState<boolean>();
  async function copy() {
    try {
      const clipboard = await import("expo-clipboard");
      setCopied(await clipboard.setStringAsync(text));
    } catch {
      setCopied(false);
    }
  }
  return (
    <>
      {text ? <PaneAction label={copied ? t("已复制", "Copied") : copied === false ? t("复制失败，重试", "Copy failed · Retry") : t("复制草稿", "Copy draft")} onPress={copy} /> : null}
      <PaneAction label={t("选择其他窗格", "Choose pane")} onPress={() => router.replace("/tmux-dashboard")} />
    </>
  );
}

export function TmuxSendFeedback({ draft, dismiss }: { draft: PaneDraft; dismiss: () => void }) {
  const { theme } = useUnistyles();
  if (draft.status === "idle") return null;
  const problem = draft.status === "failed" || draft.status === "unknown";
  const message = {
    sending: "Sending…",
    sent: "Delivered to tmux",
    unknown: "Delivery unknown. Check the pane before sending again.",
    failed: `Send failed · ${draft.error}`,
  }[draft.status];
  return (
    <View style={{ paddingHorizontal: 10, paddingTop: 4 }}>
      <Text accessibilityLiveRegion="polite" style={{ textAlign: "center", color: problem ? theme.colors.destructive : theme.colors.foregroundMuted }}>
        {message}
      </Text>
      {problem && (
        <View style={{ flexDirection: "row", justifyContent: "center", flexWrap: "wrap" }}>
          <PaneRecoveryActions text={draft.text} />
          <PaneAction label={draft.status === "unknown" ? "I checked" : "Dismiss"} onPress={dismiss} />
        </View>
      )}
    </View>
  );
}
