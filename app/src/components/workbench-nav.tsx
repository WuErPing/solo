import { router } from "expo-router";
import { FolderOpen, House, Inbox, History, Terminal } from "lucide-react-native";
import { Pressable, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import { goHome } from "@/utils/home-navigation";
import { useIsCompactFormFactor } from "@/constants/layout";
import {
  buildHostOpenProjectRoute,
  buildHostDashboardRoute,
  buildHostSessionsRoute,
  buildHostTmuxDashboardRoute,
} from "@/utils/host-routes";

const tabs = [
  { label: "Home", icon: House, route: () => "/home" as const },
  { label: "Projects", icon: FolderOpen, route: buildHostOpenProjectRoute },
  { label: "Inbox", icon: Inbox, route: buildHostDashboardRoute },
  { label: "Recent", icon: History, route: buildHostSessionsRoute },
  { label: "Tmux", icon: Terminal, route: buildHostTmuxDashboardRoute },
] as const;

export function WorkbenchNav({
  serverId,
  current,
}: {
  serverId: string;
  current: (typeof tabs)[number]["label"];
}) {
  const compact = useIsCompactFormFactor();
  const insets = useSafeAreaInsets();
  const { theme } = useUnistyles();
  if (!compact) return null;
  return (
    <View style={[styles.bar, { paddingBottom: insets.bottom }]}>
      {tabs.map(({ label, icon: Icon, route }) => {
        const selected = current === label;
        const color = selected ? theme.colors.accent : theme.colors.foregroundMuted;
        return (
          <Pressable
            key={label}
            testID={`workbench-${label.toLowerCase()}`}
            accessibilityRole="tab"
            accessibilityState={{ selected }}
            aria-selected={selected}
            style={({ pressed }) => [styles.tab, pressed && styles.pressed]}
            onPress={() => {
              if (selected) return;
              if (label === "Home") goHome();
              else router.navigate(route(serverId));
            }}
          >
            <Icon size={19} color={color} />
            <Text style={[styles.label, { color }]}>{label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  bar: {
    flexDirection: "row",
    borderTopWidth: 1,
    borderTopColor: theme.colors.border,
    backgroundColor: theme.colors.surface1,
  },
  tab: {
    flex: 1,
    minHeight: 56,
    alignItems: "center",
    justifyContent: "center",
    gap: theme.spacing[1],
  },
  pressed: { backgroundColor: theme.colors.surface2 },
  label: { fontSize: theme.fontSize.xs, fontWeight: theme.fontWeight.medium },
}));
