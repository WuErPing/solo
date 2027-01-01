import { ReadIssue, useHostReadState } from "@/components/host-read-state";
import { useCallback, useState } from "react";
import { View, Text } from "react-native";
import { useNowMs } from "@/hooks/use-now";
import { useIsFocused } from "@/hooks/use-is-focused";
import { router } from "expo-router";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import { FolderOpen } from "lucide-react-native";
import { HostHeader } from "@/components/headers/host-header";
import { Button } from "@/components/ui/button";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { useUsage } from "@/hooks/use-usage";
import { buildHostOpenProjectRoute } from "@/utils/host-routes";
import { UsageActions, UsageCards, UsageEditor } from "./usage-order";

export function UsageScreen({ serverId }: { serverId: string }) {
  const isFocused = useIsFocused();

  if (!isFocused) {
    return <View style={styles.container} />;
  }

  return <UsageScreenContent serverId={serverId} />;
}

function UsageScreenContent({ serverId }: { serverId: string }) {
  const { theme } = useUnistyles();
  const { snapshots, errors, isInitialLoad, isRevalidating, error, refreshAll, saved, refreshProvider } = useUsage({
    serverId,
  });

  const [editing, setEditing] = useState(false);
  const group = { serverId, snapshots, errors, saved, refreshProvider };
  const now = useNowMs(30_000, snapshots.length > 0);
  const [isManualRefresh, setIsManualRefresh] = useState(false);

  const handleRefresh = useCallback(() => {
    setIsManualRefresh(true);
    refreshAll({ forceRefresh: true });
  }, [refreshAll]);

  const [prevRevalidating, setPrevRevalidating] = useState(isRevalidating);
  if (prevRevalidating !== isRevalidating) {
    setPrevRevalidating(isRevalidating);
    if (!isRevalidating && isManualRefresh) {
      setIsManualRefresh(false);
    }
  }

  const openProjects = useCallback(() => {
    router.navigate(buildHostOpenProjectRoute(serverId));
  }, [serverId]);

  const hasData = snapshots.length > 0 || Object.keys(errors).length > 0;

  const { pending, issue, retry } = useHostReadState(
    serverId, hasData, isInitialLoad, error, handleRefresh,
  );

  return (
    <View style={styles.container}>
      <HostHeader
        serverId={serverId}
        showHome
        title="Usage"
        rightContent={<UsageActions editing={editing} setEditing={setEditing} hasData={hasData}
          busy={isRevalidating} pending={pending} onRefresh={retry} />}
      />

      <ReadIssue message={issue} retry={retry} busy={isRevalidating} />
      {pending ? (
        <View style={styles.loadingContainer}>
          <LoadingSpinner size="large" color={theme.colors.foregroundMuted} />
        </View>
      ) : null}

      {!pending && !issue && !hasData ? (
        <View style={styles.emptyContainer}>
          <Text style={styles.emptyText}>No usage providers configured</Text>
          <Text style={styles.emptySubtext}>
            Run solo-usage init on this host, then edit ~/.solo/usage.json
          </Text>
          <Button variant="ghost" leftIcon={FolderOpen} onPress={openProjects}>
            Projects
          </Button>
        </View>
      ) : null}

      {!pending && hasData ? (
        editing ? <UsageEditor groups={[group]} /> :
          <UsageCards group={group} now={now} onEdit={() => setEditing(true)}
            list={{ refreshing: isManualRefresh && isRevalidating, onRefresh: retry }} />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  container: {
    flex: 1,
    backgroundColor: theme.colors.surface0,
  },
  loadingContainer: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
  },
  emptyContainer: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    gap: theme.spacing[4],
    padding: theme.spacing[6],
  },
  emptyText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.lg,
  },
  emptySubtext: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    textAlign: "center",
  },
}));
