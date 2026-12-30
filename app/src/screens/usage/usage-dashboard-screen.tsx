import { ReadIssue } from "@/components/host-read-state";
import { useCallback, useEffect } from "react";
import { View, Text, ScrollView, RefreshControl } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import { useNowMs } from "@/hooks/use-now";
import { useIsFocused } from "@/hooks/use-is-focused";
import { Gauge, LayoutDashboard, RefreshCw } from "lucide-react-native";
import { BackHeader } from "@/components/headers/back-header";
import { Button } from "@/components/ui/button";
import { useAggregatedUsage } from "@/hooks/use-aggregated-usage";
import { useIsCompactFormFactor } from "@/constants/layout";
import { UsageProviderCard, UsageProviderErrorCard } from "./usage-provider-card";

export function UsageDashboardScreen() {
  const { theme } = useUnistyles();
  const insets = useSafeAreaInsets();
  const isCompact = useIsCompactFormFactor();
  const isFocused = useIsFocused();
  const {
    groups,
    configuredHosts,
    isInitialLoad,
    isRevalidating,
    error,
    refreshAll,
  } = useAggregatedUsage(isFocused);

  useEffect(() => {
    if (isFocused) {
      refreshAll();
    }
  }, [isFocused, refreshAll]);

  const handleRefresh = useCallback(() => {
    refreshAll({ forceRefresh: true });
  }, [refreshAll]);

  const recovering = configuredHosts.some((host) => !host.isConnected && host.availability !== "offline");
  const hasSnapshots = groups.some((group) => group.snapshots.length > 0);
  const now = useNowMs(30_000, isFocused && hasSnapshots);
  const hasProviderErrors = groups.some((group) => Object.keys(group.errors).length > 0);

  return (
    <View style={styles.container}>
      <BackHeader
        title="Usage"
        rightContent={
          <View style={styles.headerRight}>
            <Button
              variant="ghost"
              size="sm"
              leftIcon={RefreshCw}
              onPress={handleRefresh}
              loading={isRevalidating}
              disabled={isInitialLoad}
              testID="usage-refresh-button"
            >
              Refresh
            </Button>
          </View>
        }
      />

      <ScrollView
        style={styles.scrollView}
        contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + 16 }]}
        refreshControl={
          <RefreshControl
            refreshing={isRevalidating}
            onRefresh={handleRefresh}
            tintColor={theme.colors.foregroundMuted}
          />
        }
      >
        <ReadIssue message={error} retry={handleRefresh} busy={isRevalidating} />

        {isInitialLoad ? (
          <View style={styles.loadingContainer}>
            <Gauge size={32} color={theme.colors.foregroundMuted} />
            <Text style={styles.loadingText}>Loading usage...</Text>
          </View>
        ) : error && !hasSnapshots && !hasProviderErrors ? null : !hasSnapshots && !hasProviderErrors ? (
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
        ) : (
          <View style={isCompact ? styles.usageGridCompact : styles.usageGrid}>
            {groups.flatMap((group) => {
              const snapshotProviderIds = new Set(
                group.snapshots.map((snapshot) => snapshot.provider),
              );
              const cards = group.snapshots.map((snapshot) => (
                <UsageProviderCard
                  key={`${group.serverId}:${snapshot.provider}`}
                  snapshot={snapshot}
                  now={now}
                  hostLabel={group.serverLabel}
                />
              ));
              for (const [provider, message] of Object.entries(group.errors)) {
                if (snapshotProviderIds.has(provider)) {
                  continue;
                }
                cards.push(
                  <UsageProviderErrorCard
                    key={`${group.serverId}:${provider}:error`}
                    provider={provider}
                    message={message}
                    hostLabel={group.serverLabel}
                  />,
                );
              }
              return cards;
            })}
          </View>
        )}
      </ScrollView>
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
  headerRight: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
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
