import React, { useState } from "react";
import { Platform, Pressable, Text, View, useWindowDimensions } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { BackHeader } from "@/components/headers/back-header";
import type { useTmuxWidth } from "@/hooks/use-tmux-width";
import { paneWidths } from "@/stores/tmux-recovery-store";

const english = {
  wrap: ["Wrap", "Wrap long lines at the original font size"],
  original: ["1:1", "Keep the original grid and scroll horizontally"],
  fit: ["Fit", "Scale the entire pane to fit the screen"],
};
const chinese = {
  wrap: ["换行", "保持字号，长行自动换行"],
  original: ["原宽", "保持原始布局，可左右滑动"],
  fit: ["缩放", "缩小到屏幕宽度，查看完整布局"],
};

type Width = ReturnType<typeof useTmuxWidth>;

function WidthSelector({ width, wide }: { width: Width; wide: boolean }) {
  const [names] = useState(() => Intl.DateTimeFormat().resolvedOptions().locale.startsWith("zh") ? chinese : english);
  return (
    <View accessibilityRole="tablist" accessibilityLabel={names === chinese ? "显示模式" : "Display mode"}
      style={[styles.track, wide && styles.separate]}>
      {paneWidths.map((mode) => {
        const selected = mode === width.mode;
        const [label, hint] = names[mode];
        return <Pressable key={mode} testID={"tmux-width-" + mode} accessibilityRole="tab"
          accessibilityLabel={label} accessibilityHint={hint} aria-selected={selected}
          onPointerDown={Platform.OS === "web" ? (event) => event.preventDefault() : undefined}
          onPress={() => width.select(mode)} hitSlop={{ top: 5, bottom: 5 }}
          style={({ pressed }) => [styles.option, wide && styles.grow, selected && styles.selected, pressed && styles.pressed]}>
          <Text numberOfLines={1} style={[styles.label, selected && styles.selectedText]}>{label}</Text>
        </Pressable>;
      })}
    </View>
  );
}

export function TmuxConsoleHeader({ title, subtitle, width, children }: {
  title: string; subtitle: string; width: Width; children: React.ReactNode;
}) {
  const { width: viewport, fontScale } = useWindowDimensions();
  const separate = viewport < 350 || fontScale > 1.2;
  return <>
    <BackHeader titleAccessory={<View style={styles.identity}>
      <Text numberOfLines={1} style={styles.title}>{title}</Text>
      <Text numberOfLines={1} ellipsizeMode="middle" style={styles.subtitle}>{subtitle}</Text>
    </View>} rightContent={<View style={styles.actions}>
      {!separate && <WidthSelector width={width} wide={false} />}
      {children}
    </View>} />
    {separate && <WidthSelector width={width} wide />}
  </>;
}

const styles = StyleSheet.create((theme) => ({
  identity: { flexShrink: 1, minWidth: 0, gap: 2, marginRight: 6 },
  title: { fontSize: 16, fontWeight: "600", color: theme.colors.foreground },
  subtitle: { fontSize: 12, color: theme.colors.foregroundMuted },
  actions: { flexDirection: "row", alignItems: "center", gap: 3 },
  track: { flexDirection: "row", padding: 3, borderRadius: 12, backgroundColor: theme.colors.surface2 },
  separate: { marginHorizontal: 10, marginVertical: 5 },
  grow: { flex: 1 },
  option: { minWidth: 44, minHeight: 32, borderRadius: 9, justifyContent: "center", alignItems: "center" },
  selected: { backgroundColor: theme.colors.primary },
  pressed: { opacity: 0.68 },
  label: { fontSize: 13, fontWeight: "500", color: theme.colors.foregroundMuted },
  selectedText: { color: theme.colors.background, fontWeight: "700" },
}));
