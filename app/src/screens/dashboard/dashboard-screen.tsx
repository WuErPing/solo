import { MenuHeader } from "@/components/headers/menu-header";
import { WorkbenchNav } from "@/components/workbench-nav";
import { Button } from "@/components/ui/button";
import { getHostRuntimeStore, useHosts, useHostAvailability, useHostGroupAvailability } from "@/runtime/host-runtime";
import { groupWorkbench, WORKBENCH_LABELS, WORKBENCH_ORDER } from "@/utils/workbench";
import { useCallback, useMemo, useState } from "react";
import { View, Text, Pressable, ScrollView, RefreshControl } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import { router } from "expo-router";
import {
  Activity,
  AlertTriangle,
  MessageCircle,
  Clock,
  LayoutDashboard,
  Terminal,
} from "lucide-react-native";
import { BackHeader } from "@/components/headers/back-header";
import { useAggregatedAgents } from "@/hooks/use-aggregated-agents";
import { deriveSidebarStateBucket } from "@/utils/sidebar-agent-state";
import { getStatusDotColor } from "@/utils/status-dot-color";
import { formatTimeAgo } from "@/utils/time";
import { shortenPath } from "@/utils/shorten-path";
import { useIsCompactFormFactor } from "@/constants/layout";
import type { AggregatedAgent } from "@/hooks/use-aggregated-agents";
import type { SidebarStateBucket } from "@/utils/sidebar-agent-state";
import { buildHostAgentDetailRoute } from "@/utils/host-routes";

const icons = {
  running: Activity,
  needs_input: AlertTriangle,
  failed: AlertTriangle,
  attention: MessageCircle,
  done: Clock,
};

function StatusCard({
  label,
  count,
  icon: Icon,
  color,
  isActive,
  onPress,
}: {
  label: string;
  count: number;
  icon: typeof Activity;
  color: string;
  isActive: boolean;
  onPress: () => void;
}) {
  useUnistyles();

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: isActive }}
      onPress={onPress}
      style={({ pressed }) => [
        styles.statusCard,
        isActive && styles.statusCardActive,
        pressed && styles.statusCardPressed,
      ]}
    >
      <View style={[styles.statusIconWrap, { backgroundColor: color + "18" }]}>
        <Icon size={20} color={color} />
      </View>
      <Text style={styles.statusCount}>{count}</Text>
      <Text style={styles.statusLabel}>{label}</Text>
    </Pressable>
  );
}

function AgentCard({ agent }: { agent: AggregatedAgent }) {
  const { theme } = useUnistyles();
  const bucket = deriveSidebarStateBucket(agent);
  const status = useHostAvailability(agent.serverId);
  const statusColor = getStatusDotColor({ theme, bucket }) ?? theme.colors.foregroundMuted;
  const timeAgo = formatTimeAgo(agent.lastActivityAt);
  const projectPath = shortenPath(agent.cwd);

  const handlePress = useCallback(() => {
    const route = buildHostAgentDetailRoute(agent.serverId, agent.id);
    router.navigate(route as never);
  }, [agent.serverId, agent.id]);

  return (
    <Pressable
      accessibilityRole="button"
      onPress={handlePress}
      style={({ pressed }) => [styles.agentCard, pressed && styles.agentCardPressed]}
    >
      <View style={styles.agentCardHeader}>
        <View style={[styles.statusIndicator, { backgroundColor: statusColor }]} />
        <Text style={styles.statusLabel}>{WORKBENCH_LABELS[bucket]}</Text>
        <Text style={styles.agentTitle} numberOfLines={1}>
          {agent.title || "New session"}
        </Text>
      </View>

      <View style={styles.agentCardMeta}>
        <View style={styles.metaRow}>
          <Terminal size={12} color={theme.colors.foregroundMuted} />
          <Text style={styles.metaText} numberOfLines={1}>
            {agent.serverLabel}
            {status === "offline" ? " · Offline snapshot" : ""}
          </Text>
        </View>
        <View style={styles.metaRow}>
          <Clock size={12} color={theme.colors.foregroundMuted} />
          <Text style={styles.metaText}>{timeAgo}</Text>
        </View>
        {projectPath ? (
          <View style={styles.metaRow}>
            <Activity size={12} color={theme.colors.foregroundMuted} />
            <Text style={styles.metaText} numberOfLines={1}>
              {projectPath}
            </Text>
          </View>
        ) : null}
      </View>

      {(agent.pendingPermissionCount ?? 0) > 0 ? (
        <View style={styles.badge}>
          <AlertTriangle size={12} color={theme.colors.palette.amber[500]} />
          <Text style={styles.badgeText}>Review · {agent.pendingPermissionCount} pending</Text>
        </View>
      ) : null}
    </Pressable>
  );
}

export function DashboardScreen({ serverId }: { serverId?: string }) {
  const { theme } = useUnistyles();
  const insets = useSafeAreaInsets();
  const isCompact = useIsCompactFormFactor();
  const [scope, setScope] = useState<string | null>(serverId ?? null);
  const [limit, setLimit] = useState(30);
  const { agents, isInitialLoad, isRevalidating, refreshAll } = useAggregatedAgents({ serverId: scope ?? undefined });

  const [selectedBucket, setSelectedBucket] = useState<SidebarStateBucket | null>(null);

  const hosts = useHosts();
  const shownHosts = useMemo(() => scope ? hosts.filter((host) => host.serverId === scope) : hosts, [scope, hosts]);
  const availability = useHostGroupAvailability(shownHosts);
  const groups = useMemo(() => groupWorkbench(agents, scope), [agents, scope]);
  const displayedAgents = useMemo(
    () => (selectedBucket ? groups[selectedBucket] : WORKBENCH_ORDER.flatMap((key) => groups[key])),
    [groups, selectedBucket],
  );
  const counts = (
    <View style={styles.headerBadge}>
      <Text style={styles.headerBadgeText}>
        {groups.needs_input.length} need input · {groups.running.length} running
      </Text>
    </View>
  );

  return (
    <View style={styles.container}>
      {serverId ? (
        <MenuHeader title="Inbox" rightContent={counts} />
      ) : (
        <BackHeader title="Inbox" rightContent={counts} />
      )}
      <ScrollView
        style={styles.scrollView}
        contentContainerStyle={[
          styles.content,
          { paddingBottom: (serverId && isCompact ? 0 : insets.bottom) + 16 },
        ]}
        refreshControl={
          <RefreshControl
            refreshing={isRevalidating}
            onRefresh={refreshAll}
            tintColor={theme.colors.foregroundMuted}
          />
        }
      >
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.scope}
        >
          {[{ serverId: null, label: "All hosts" }, ...hosts].map((host) => (
            <Button
              key={host.serverId ?? "all"}
              variant={scope === host.serverId ? "secondary" : "ghost"}
              accessibilityState={{ selected: scope === host.serverId }}
              onPress={() => {
                setLimit(30);
                setScope(host.serverId);
                setSelectedBucket(null);
              }}
            >
              {host.serverId && host.serverId === serverId ? `Current · ${host.label}` : host.label}
            </Button>
          ))}
        </ScrollView>
        <View style={styles.statusCardsContainer}>
          {WORKBENCH_ORDER.map((bucket) => (
            <StatusCard
              key={bucket}
              label={WORKBENCH_LABELS[bucket]}
              count={groups[bucket].length}
              icon={icons[bucket]}
              color={getStatusDotColor({ theme, bucket }) ?? theme.colors.foregroundMuted}
              isActive={selectedBucket === bucket}
              onPress={() => {
                setLimit(30);
                setSelectedBucket(selectedBucket === bucket ? null : bucket);
              }}
            />
          ))}
        </View>

        {/* Agent Grid */}
        {shownHosts.length > 0 && availability === "offline" && !displayedAgents.length ? (
          <View style={styles.emptyContainer}>
            <Text style={styles.emptyTitle}>Host offline</Text>
            <Button onPress={() => shownHosts.forEach((host) => {
              void getHostRuntimeStore().retryConnection(host.serverId);
            })}>Retry</Button>
          </View>
        ) : isInitialLoad ? (
          <View style={styles.loadingContainer}>
            <Activity size={32} color={theme.colors.foregroundMuted} />
            <Text style={styles.loadingText}>Loading agents...</Text>
          </View>
        ) : displayedAgents.length === 0 ? (
          <View style={styles.emptyContainer}>
            <LayoutDashboard size={48} color={theme.colors.foregroundMuted} />
            <Text style={styles.emptyTitle}>
              {selectedBucket ? "No agents in this category" : "No agents yet"}
            </Text>
            <Text style={styles.emptySubtitle}>
              {selectedBucket
                ? "Try selecting a different filter"
                : hosts.length
                  ? "Start an agent from a project to see it here"
                  : "Connect to a host to see your agents"}
            </Text>
          </View>
        ) : (
          <View style={isCompact ? styles.agentGridCompact : styles.agentGrid}>
            {displayedAgents.slice(0, limit).map((agent) => (
              <AgentCard key={`${agent.serverId}:${agent.id}`} agent={agent} />
            ))}
          </View>
        )}
        {displayedAgents.length > limit && (
          <Button onPress={() => setLimit((count) => count + 30)}>Load more</Button>
        )}
      </ScrollView>
      {serverId ? <WorkbenchNav serverId={serverId} current="Inbox" /> : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  container: {
    flex: 1,
    backgroundColor: theme.colors.surface0,
  },
  scrollView: {
    flex: 1,
  },
  content: {
    padding: 16,
    gap: 16,
  },
  headerBadge: {
    backgroundColor: theme.colors.surface2,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: theme.borderRadius.full,
  },
  headerBadgeText: {
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
    color: theme.colors.foregroundMuted,
  },
  scope: { gap: 6, alignItems: "center" },
  statusCardsContainer: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
  },
  statusCard: {
    flexDirection: "row",
    minHeight: 46,
    paddingHorizontal: 8,
    borderRadius: theme.borderRadius.xl,
    backgroundColor: theme.colors.surface1,
    alignItems: "center",
    gap: 8,
    borderWidth: 2,
    borderColor: "transparent",
  },
  statusCardActive: {
    borderColor: theme.colors.accent,
  },
  statusCardPressed: {
    opacity: 0.8,
  },
  statusIconWrap: {
    width: 25,
    height: 25,
    borderRadius: theme.borderRadius.lg,
    alignItems: "center",
    justifyContent: "center",
  },
  statusCount: {
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.bold,
    color: theme.colors.foreground,
  },
  statusLabel: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
    fontWeight: theme.fontWeight.medium,
  },
  agentGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 12,
  },
  agentGridCompact: {
    gap: 12,
  },
  agentCard: {
    flex: 1,
    minWidth: 280,
    maxWidth: "100%",
    padding: 16,
    borderRadius: theme.borderRadius.xl,
    backgroundColor: theme.colors.surface1,
    gap: 12,
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  agentCardPressed: {
    backgroundColor: theme.colors.surface2,
  },
  agentCardHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  statusIndicator: {
    width: 8,
    height: 8,
    borderRadius: theme.borderRadius.full,
  },
  agentTitle: {
    flex: 1,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.semibold,
    color: theme.colors.foreground,
  },
  agentCardMeta: {
    gap: 6,
  },
  metaRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  metaText: {
    flex: 1,
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
  badge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    alignSelf: "flex-start",
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: theme.borderRadius.full,
    backgroundColor: theme.colors.surface2,
  },
  badgeText: {
    fontSize: theme.fontSize.xs,
    fontWeight: theme.fontWeight.medium,
    color: theme.colors.palette.amber[500],
  },
  loadingContainer: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 12,
    paddingVertical: 60,
  },
  loadingText: {
    fontSize: theme.fontSize.base,
    color: theme.colors.foregroundMuted,
  },
  emptyContainer: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 12,
    paddingVertical: 60,
  },
  emptyTitle: {
    fontSize: theme.fontSize.lg,
    fontWeight: theme.fontWeight.semibold,
    color: theme.colors.foreground,
  },
  emptySubtitle: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
}));
