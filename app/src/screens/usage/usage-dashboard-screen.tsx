import { ReadIssue } from "@/components/host-read-state";
import { memo, useCallback, useState } from "react";
import { FlatList, View, Text, RefreshControl } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import { useNowMs } from "@/hooks/use-now";
import { useIsFocused } from "@/hooks/use-is-focused";
import { Gauge, LayoutDashboard } from "lucide-react-native";
import { HostHeader } from "@/components/headers/host-header";
import { Button } from "@/components/ui/button";
import { useAggregatedUsage, type AggregatedUsageGroup } from "@/hooks/use-aggregated-usage";
import { useIsCompactFormFactor } from "@/constants/layout";
import { UsageActions, UsageCards, UsageEditor } from "./usage-order";

const viewport = { viewAreaCoveragePercentThreshold: 1 };
const hostKey = (group: AggregatedUsageGroup) => group.serverId;
const HostCards = memo(function HostCards({ active, compact, edit, ...group }: AggregatedUsageGroup & {
  active: boolean; compact: boolean; edit: (id: string) => void;
}) {
  const now = useNowMs(30_000, active && group.snapshots.length > 0);
  return <View style={compact ? styles.usageGridCompact : styles.usageGrid}>
    <UsageCards group={group} now={now} active={active} onEdit={() => edit(group.serverId)} />
  </View>;
});

export function UsageDashboardScreen() {
  const { theme } = useUnistyles();
  const insets = useSafeAreaInsets();
  const isCompact = useIsCompactFormFactor();
  const isFocused = useIsFocused();
  const {
    groups: readings,
    configuredHosts,
    isInitialLoad,
    isRevalidating,
    error,
    refreshAll,
  } = useAggregatedUsage(isFocused);

  const [editor, setEditor] = useState<string | null>(null);
  const handleRefresh = useCallback(() => {
    refreshAll({ forceRefresh: true });
  }, [refreshAll]);

  const recovering = configuredHosts.some((host) => !host.isConnected && host.availability !== "offline");
  // A connected host without quota providers should not disable direct dragging.
  const groups = readings.filter((group) => group.snapshots.length || Object.keys(group.errors).length);
  const single = isCompact && groups.length === 1 && !isInitialLoad;
  const now = useNowMs(30_000, single && isFocused && editor === null);
  const [visible, setVisible] = useState<Set<number> | null>(null);
  const onVisible = useCallback(({ viewableItems }: { viewableItems: { index?: number | null }[] }) => {
    setVisible(new Set(viewableItems.flatMap(row => row.index == null ? [] : [row.index])));
  }, []);
  const hasData = groups.length > 0;

  return (
    <View style={styles.container}>
      <HostHeader
        title="Usage"
        rightContent={<UsageActions editing={editor !== null} setEditing={(open) => setEditor(open ? "" : null)}
          hasData={hasData} busy={isRevalidating} pending={isInitialLoad} onRefresh={handleRefresh} />}
      />

      {editor !== null ? <UsageEditor groups={groups} initialHost={editor} /> :
        single ? <>
          <ReadIssue message={error} retry={handleRefresh} busy={isRevalidating} />
          <UsageCards group={groups[0]} now={now} onEdit={() => setEditor(groups[0].serverId)}
            list={{ refreshing: isRevalidating, onRefresh: handleRefresh }} />
        </> : <FlatList
        data={groups} keyExtractor={hostKey}
        initialNumToRender={2} maxToRenderPerBatch={3} windowSize={5}
        viewabilityConfig={viewport} onViewableItemsChanged={onVisible}
        renderItem={({ item, index }) => <HostCards {...item} compact={isCompact} edit={setEditor}
          active={isFocused && (visible?.has(index) ?? index === 0)} />}
        style={styles.scrollView}
        contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + 16 }]}
        refreshControl={
          <RefreshControl
            refreshing={isRevalidating}
            onRefresh={handleRefresh}
            tintColor={theme.colors.foregroundMuted}
          />
        }
        ListHeaderComponent={error ? <ReadIssue message={error} retry={handleRefresh} busy={isRevalidating} /> : undefined}
        ListEmptyComponent={isInitialLoad ? (
          <View style={styles.loadingContainer}>
            <Gauge size={32} color={theme.colors.foregroundMuted} />
            <Text style={styles.loadingText}>Loading usage...</Text>
          </View>
        ) : !error && !hasData ? (
          <View style={styles.emptyContainer}>
            <LayoutDashboard size={48} color={theme.colors.foregroundMuted} />
            {configuredHosts.length === 0 ? (
              <>
                <Text style={styles.emptyTitle}>No hosts configured</Text>
                <Text style={styles.emptySubtitle}>
                  Add a host to see usage dashboards
                </Text>
              </>
            ) : recovering && configuredHosts.every((host) => !host.isConnected) ? (
              <Text style={styles.emptyTitle}>Connecting to hosts…</Text>
            ) : configuredHosts.every((host) => !host.isConnected) ? (
              <>
                <Text style={styles.emptyTitle}>Hosts are offline</Text>
                <Text style={styles.emptySubtitle}>
                  Solo will keep trying to reconnect.
                </Text>
                <Button onPress={handleRefresh}>Retry</Button>
              </>
            ) : (
              <>
                <Text style={styles.emptyTitle}>No usage providers configured</Text>
                <Text style={styles.emptySubtitle}>
                  Run solo-usage init on your host, then edit
                  ~/.solo/usage.json
                </Text>
              </>
            )}
          </View>
        ) : undefined}
      />}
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
  usageGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 12,
  },
  usageGridCompact: {
    gap: 12,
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
    textAlign: "center",
  },
}));
