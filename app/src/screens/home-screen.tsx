import { useExclusiveAction } from "@/hooks/use-exclusive-action";
import { useAggregatedAgents } from "@/hooks/use-aggregated-agents";
import { memo, useState } from "react";
import { router, type Href } from "expo-router";
import {
  ArrowRight,
  Bot,
  Calendar,
  ChevronRight,
  FolderOpen,
  Gauge,
  History,
  Inbox,
  Lightbulb,
  Monitor,
  Settings,
  Terminal,
  type LucideIcon,
} from "lucide-react-native";
import { Pressable, ScrollView, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import { ScreenHeader } from "@/components/headers/screen-header";
import { HeaderIconBadge } from "@/components/headers/header-icon-badge";
import { ScreenTitle } from "@/components/headers/screen-title";
import { SoloLogo } from "@/components/icons/solo-logo";
import { availabilityLabel } from "@/runtime/host-recovery";
import {
  getHostRuntimeStore,
  useHostAvailability,
  useHosts,
} from "@/runtime/host-runtime";
import { useLastNavigationWorkspaceRouteSelection } from "@/stores/navigation-active-workspace-store";
import { usePanelStore } from "@/stores/panel-store";
import { useSessionStore } from "@/stores/session-store";
import type { HostProfile } from "@/types/host-connection";
import {
  buildDashboardRoute,
  buildHostOpenProjectRoute,
  buildHostSessionsRoute,
  buildHostTmuxDashboardRoute,
  buildHostWorkspaceRoute,
  buildSettingsHostRoute,
  buildSettingsRoute,
  buildUsageRoute,
} from "@/utils/host-routes";

import { useTasks } from "./tasks/use-tasks";
import { homeAttention } from "./home-attention";

const hostActions = [
  { label: "Projects", icon: FolderOpen, route: buildHostOpenProjectRoute },
  { label: "Recent", icon: History, route: buildHostSessionsRoute },
  { label: "Tmux", icon: Terminal, route: buildHostTmuxDashboardRoute },
];

function openFromHome(href: Href) {
  // A saved drawer can cover the next workspace, even when reached via Inbox.
  usePanelStore.getState().showMobileAgent();
  router.navigate(href);
}

function Shortcut({
  label,
  icon: Icon,
  href,
  host,
  color,
  count,
}: {
  count?: number;
  label: string;
  icon: LucideIcon;
  href: Href;
  host?: HostProfile;
  color: string;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={host ? `${label} on ${host.label}` : label}
      testID={`home-${label.toLowerCase()}${host ? "-" + host.serverId : ""}`}
      style={({ pressed }) => [styles.shortcut, !host && styles.tile, pressed && styles.pressed]}
      onPress={() => openFromHome(href)}
    >
      <Icon size={host ? 19 : 22} color={color} />
      <Text style={styles.caption}>{count ? label + " · " + count : label}</Text>
    </Pressable>
  );
}

const HostCard = memo(function HostCard({ host }: { host: HostProfile }) {
  const { theme } = useUnistyles();
  const status = useHostAvailability(host.serverId);
  const [retrying, setRetrying] = useState(false);
  const online = status === "online";
  const label = retrying && !online ? "Retrying…" : availabilityLabel[status];
  const transports = Array.from(
    new Set(host.connections.map(({ type }) => (type === "relay" ? "Relay" : "Direct"))),
  ).join(" + ");
  const retry = useExclusiveAction(async () => {
    setRetrying(true);
    try {
      await getHostRuntimeStore().retryConnection(host.serverId);
    } catch {
      // The host stays offline and the user can retry or inspect its settings.
    } finally {
      setRetrying(false);
    }
  });
  const color = online ? theme.colors.accentBright : theme.colors.foregroundMuted;
  return (
    <View style={styles.card} testID={`home-card-${host.serverId}`}>
      <Pressable
        accessibilityRole="button"
        testID={`home-host-${host.serverId}`}
        style={({ pressed }) => [styles.summary, pressed && styles.pressed]}
        onPress={() => openFromHome(buildSettingsHostRoute(host.serverId))}
      >
        <View style={styles.device}>
          <Monitor color={theme.colors.foreground} size={20} />
        </View>
        <View style={styles.details}>
          <Text style={styles.name}>{host.label}</Text>
          <View style={styles.status}>
            <View style={[styles.dot, { backgroundColor: color }]} />
            {label ? <Text style={styles.muted}>{label}</Text> : null}
            {!online && transports ? <Text style={styles.muted}>{transports}</Text> : null}
          </View>
        </View>
        <ChevronRight size={18} color={theme.colors.foregroundMuted} />
      </Pressable>
      {status === "offline" && !retrying ? (
        <Pressable
          accessibilityRole="button"
          testID={`home-retry-${host.serverId}`}
          onPress={retry}
          style={({ pressed }) => [styles.retry, pressed && styles.pressed]}
        >
          <Text style={styles.retryLabel}>Retry</Text>
        </Pressable>
      ) : null}
      <View style={styles.actions}>
        {hostActions.map(({ label, icon, route }) => (
          <Shortcut
            key={label}
            label={label}
            icon={icon}
            color={theme.colors.foreground}
            host={host}
            href={route(host.serverId)}
          />
        ))}
      </View>
    </View>
  );
});

function ContinueWorkspace({ hosts }: { hosts: HostProfile[] }) {
  const { theme } = useUnistyles();
  const last = useLastNavigationWorkspaceRouteSelection();
  const workspace = useSessionStore((state) =>
    last ? state.sessions[last.serverId]?.workspaces.get(last.workspaceId) : undefined,
  );
  const host = hosts.find(({ serverId }) => serverId === last?.serverId);
  const status = useHostAvailability(last?.serverId ?? "");
  if (!last || !host || !workspace) return null;
  return (
    <Pressable
      accessibilityRole="button"
      testID="home-continue"
      style={({ pressed }) => [styles.resume, pressed && styles.pressed]}
      onPress={() => openFromHome(buildHostWorkspaceRoute(last.serverId, last.workspaceId))}
    >
      <View style={styles.details}>
        <Text style={styles.muted} numberOfLines={1}>
          Continue · {host.label}{status === "offline" ? " · Offline" : ""}
        </Text>
        <Text style={styles.name} numberOfLines={1}>
          {workspace.projectDisplayName && workspace.projectDisplayName !== workspace.name ?
            workspace.projectDisplayName + " / " : ""}{workspace.name}
        </Text>
      </View>
      <ArrowRight size={20} color={theme.colors.accentBright} />
    </Pressable>
  );
}

function Attention({ rows, connected }: Pick<ReturnType<typeof useTasks>, "rows" | "connected">) {
  const { agents } = useAggregatedAgents({ attentionOnly: true });
  const { theme } = useUnistyles();
  const [limit, setLimit] = useState(2);
  const items = homeAttention(agents, rows);
  if (!items.length) return null;
  return (
    <View style={styles.attention} testID="home-attention">
      <Text accessibilityRole="header" style={styles.attentionTitle}>Needs attention · {items.length}</Text>
      {items.slice(0, limit).map((item) => {
        const online = connected.some(h => h.serverId === item.serverId);
        const subtitle = [item.host, !online && "Saved", item.reason].filter(Boolean).join(" · ");
        return (
          <Pressable
            key={item.key}
            accessibilityRole="button"
            accessibilityLabel={item.title + " · " + subtitle}
            onPress={() => openFromHome(item.href)}
            style={({ pressed }) => [styles.attentionRow, pressed && styles.pressed]}
          >
            <View style={styles.details}>
              <Text style={styles.name} numberOfLines={1}>{item.title}</Text>
              <Text style={styles.muted} numberOfLines={2}>{subtitle}</Text>
            </View>
            <ChevronRight size={17} color={theme.colors.foregroundMuted} />
          </Pressable>
        );
      })}
      {items.length > 2 && (
        <Pressable accessibilityRole="button" style={styles.retry}
          onPress={() => setLimit(limit < items.length ? limit + 8 : 2)}>
          <Text style={styles.retryLabel}>{limit < items.length ? "Show more" : "Show less"}</Text>
        </Pressable>
      )}
    </View>
  );
}

export function HomeScreen() {
  const insets = useSafeAreaInsets();
  const { theme } = useUnistyles();
  const hosts = useHosts();
  const { count, rows, connected } = useTasks(true);
  return (
    <View style={styles.page} testID="home-screen">
      <ScreenHeader
        left={
          <>
            <HeaderIconBadge>
              <SoloLogo size={28} fadeDuration={0} />
            </HeaderIconBadge>
            <ScreenTitle>Home</ScreenTitle>
          </>
        }
        right={
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Settings"
            testID="home-settings"
            onPress={() => openFromHome(buildSettingsRoute())}
            style={({ pressed }) => [styles.settings, pressed && styles.pressed]}
          >
            <Settings size={21} color={theme.colors.foreground} />
          </Pressable>
        }
      />
      <ScrollView
        contentContainerStyle={{
          paddingLeft: insets.left,
          paddingRight: insets.right,
          paddingBottom: insets.bottom,
        }}
      >
        <View style={styles.content}>
          <ContinueWorkspace hosts={hosts} />
          <Attention rows={rows} connected={connected} />
          <View style={styles.tools}>
            <Shortcut
              label="Inbox"
              icon={Inbox}
              color={theme.colors.accentBright}
              href={buildDashboardRoute()}
            />
            <Shortcut
              label="Usage"
              icon={Gauge}
              color={theme.colors.palette.orange[500]}
              href={buildUsageRoute()}
            />
            <Shortcut
              label="Ideas"
              icon={Lightbulb}
              color={theme.colors.palette.purple[500]}
              href="/ideas"
            />
            <Shortcut
              label="Tasks"
              count={count}
              icon={Calendar}
              color={theme.colors.palette.blue[500]}
              href="/tasks"
            />
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Agent Center"
            testID="home-agent-center"
            onPress={() => openFromHome("/agent-center")}
            style={({ pressed }) => [styles.resume, pressed && styles.pressed]}
          >
            <Bot size={22} color={theme.colors.accentBright} />
            <View style={styles.details}>
              <Text style={styles.name}>Agent Center</Text>
              <Text style={styles.muted}>Sessions, terminals and provider status</Text>
            </View>
            <ChevronRight size={17} color={theme.colors.foregroundMuted} />
          </Pressable>
          <Text accessibilityRole="header" style={styles.heading}>
            Hosts
          </Text>
          <View style={styles.hosts}>
            {hosts.map((host) => (
              <HostCard key={host.serverId} host={host} />
            ))}
            {!hosts.length && (
              <Pressable
                accessibilityRole="button"
                style={styles.resume}
                onPress={() => openFromHome("/welcome")}
              >
                <Text style={styles.name}>Connect a host</Text>
                <ArrowRight size={20} color={theme.colors.accentBright} />
              </Pressable>
            )}
          </View>
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  page: { flex: 1, backgroundColor: theme.colors.surface0 },
  settings: {
    width: 44,
    height: 44,
    justifyContent: "center",
    alignItems: "center",
    borderRadius: 12,
  },
  content: { width: "100%", maxWidth: 840, alignSelf: "center", padding: 16, gap: 14 },
  attention: {
    backgroundColor: theme.colors.surface1, borderRadius: 16, overflow: "hidden",
    borderWidth: 1, borderColor: theme.colors.border,
  },
  attentionTitle: { paddingHorizontal: 14, paddingVertical: 10, fontWeight: "600", color: theme.colors.accentBright },
  attentionRow: {
    flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 14, paddingVertical: 10,
    borderTopWidth: 1, borderColor: theme.colors.border,
  },
  heading: { fontSize: 18, fontWeight: "600", color: theme.colors.foreground, marginTop: 8 },
  tools: { flexDirection: "row", gap: 10 },
  tile: { backgroundColor: theme.colors.surface2, borderRadius: 14, minHeight: 80 },
  hosts: { flexDirection: "row", flexWrap: "wrap", gap: 14 },
  card: {
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 340,
    minWidth: 0,
    backgroundColor: theme.colors.surface1,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: theme.colors.border,
    overflow: "hidden",
  },
  summary: { flexDirection: "row", alignItems: "center", gap: 12, padding: 14, flexGrow: 1 },
  device: {
    width: 38,
    height: 38,
    borderRadius: 12,
    backgroundColor: theme.colors.surface2,
    justifyContent: "center",
    alignItems: "center",
  },
  details: { flex: 1, minWidth: 0, gap: 4 },
  status: { flexDirection: "row", alignItems: "center", gap: 6 },
  dot: { width: 7, height: 7, borderRadius: 4 },
  name: { fontSize: 15, fontWeight: "600", color: theme.colors.foreground },
  muted: { fontSize: 13, color: theme.colors.foregroundMuted },
  retry: {
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: theme.colors.surface2,
  },
  retryLabel: { fontSize: 14, color: theme.colors.foreground, fontWeight: "600" },
  actions: { flexDirection: "row", borderTopWidth: 1, borderTopColor: theme.colors.border },
  shortcut: {
    flex: 1,
    minWidth: 0,
    minHeight: 68,
    justifyContent: "center",
    alignItems: "center",
    gap: 7,
    paddingVertical: 10,
  },
  caption: { fontSize: 13, color: theme.colors.foreground, textAlign: "center" },
  resume: {
    width: "100%",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    padding: 16,
    borderRadius: 14,
    backgroundColor: theme.colors.surface1,
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  pressed: { opacity: 0.55 },
}));
