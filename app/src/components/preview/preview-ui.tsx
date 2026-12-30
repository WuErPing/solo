import { Pressable, Text } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import type { LucideIcon } from "lucide-react-native";

export function Tool({ label, icon: Icon, disabled, selected, onPress, onLongPress, text }: {
  label: string;
  icon?: LucideIcon;
  disabled?: boolean;
  selected?: boolean;
  onPress: () => void;
  onLongPress?: () => void;
  text?: string;
}) {
  const { theme } = useUnistyles();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled, selected }}
      disabled={disabled}
      onPress={onPress}
      onLongPress={onLongPress}
      style={({ pressed }) => [styles.tool, (selected || pressed) && styles.selected, disabled && styles.disabled]}
    >
      {Icon ? <Icon size={16} color={theme.colors.foreground} /> : null}
      {text ? <Text style={styles.label}>{text}</Text> : null}
    </Pressable>
  );
}

export const styles = StyleSheet.create((theme) => ({
  page: { flex: 1, minHeight: 0, backgroundColor: theme.colors.surface0 },
  frame: { flex: 1, minHeight: 0, overflow: "hidden", backgroundColor: "#fff" },
  bar: {
    flexDirection: "row", flexWrap: "wrap", alignItems: "center", minHeight: 42,
    paddingHorizontal: 4, paddingVertical: 3, borderBottomWidth: 1, borderColor: theme.colors.border,
  },
  tool: {
    minWidth: 32, minHeight: 38, paddingHorizontal: 5, borderRadius: 7,
    flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 4,
  },
  options: { flexDirection: "row", flexWrap: "wrap", gap: 3, alignItems: "center" },
  overview: { position: "absolute", right: 12, bottom: 12, width: 84, height: 60, borderRadius: 5,
    backgroundColor: "rgba(23,33,47,.7)", overflow:"hidden" },
  reveal: { position:"absolute", top:6, right:8, zIndex:10, backgroundColor: theme.colors.surface1, borderRadius:8 },
  input: { flex: 1, minWidth: 100, paddingHorizontal: 10, color: theme.colors.foreground, fontSize: 15 },
  selected: { backgroundColor: theme.colors.surface2 },
  disabled: { opacity: 0.35 },
  label: { fontSize: 13, color: theme.colors.foreground },
  title: { fontSize: 18, fontWeight: "600", color: theme.colors.foreground },
  address: { flex: 1, fontSize: 13, color: theme.colors.foregroundMuted, marginHorizontal: 5 },
  spacer: { flexGrow: 1 },
  notice: { backgroundColor: theme.colors.surface1, padding: 10 },
  message: { padding: 12, color: theme.colors.destructive, backgroundColor: theme.colors.surface1 },
  console: { maxHeight: "35%", padding: 10, backgroundColor: theme.colors.surface1 },
  log: { fontSize: 12, lineHeight: 18, color: theme.colors.foreground },
  center: { flex: 1, justifyContent: "center", alignItems: "center", padding: 24, gap: 12 },
}));
