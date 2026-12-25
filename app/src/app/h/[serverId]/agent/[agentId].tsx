import { useCallback, useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { goHome } from "@/utils/home-navigation";
import { Button } from "@/components/ui/button";
import { useLocalSearchParams, useRouter, type Href } from "expo-router";
import { HostRouteBootstrapBoundary } from "@/components/host-route-bootstrap-boundary";
import { useSessionStore } from "@/stores/session-store";
import { useResolveWorkspaceIdByCwd } from "@/stores/session-store-hooks";
import {
  getHostRuntimeStore,
  useHostLabel,
  useHostRuntimeClient,
  useHostRuntimeIsConnected,
} from "@/runtime/host-runtime";

import { resolveWorkspaceIdByExecutionDirectory } from "@/utils/workspace-execution";
import { prepareWorkspaceTab } from "@/utils/workspace-navigation";

export default function HostAgentReadyRoute() {
  return (
    <HostRouteBootstrapBoundary>
      <HostAgentReadyRouteContent />
    </HostRouteBootstrapBoundary>
  );
}

function HostAgentReadyRouteContent() {
  const router = useRouter();
  const params = useLocalSearchParams<{
    serverId?: string;
    agentId?: string;
  }>();
  const redirectedRef = useRef(false);
  const serverId = typeof params.serverId === "string" ? params.serverId : "";
  const agentId = typeof params.agentId === "string" ? params.agentId : "";
  const client = useHostRuntimeClient(serverId);
  const isConnected = useHostRuntimeIsConnected(serverId);
  const hostLabel = useHostLabel(serverId);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const openInbox = useCallback(() => router.replace("/dashboard"), [router]);
  const retry = useCallback(() => {
    setFailed(false);
    setAttempt((value) => value + 1);
    if (!isConnected) {
      void getHostRuntimeStore()
        .retryConnection(serverId)
        .catch(() => setFailed(true));
    }
  }, [isConnected, serverId]);
  const agentCwd = useSessionStore((state) => {
    if (!serverId || !agentId) {
      return null;
    }
    return state.sessions[serverId]?.agents?.get(agentId)?.cwd ?? null;
  });
  const hasHydratedWorkspaces = useSessionStore((state) =>
    serverId ? (state.sessions[serverId]?.hasHydratedWorkspaces ?? false) : false,
  );
  const resolvedWorkspaceId = useResolveWorkspaceIdByCwd(serverId, agentCwd);

  useEffect(() => {
    if (redirectedRef.current) {
      return;
    }
    if (!serverId || !agentId) {
      redirectedRef.current = true;
      router.replace("/" as Href);
      return;
    }

    if (isConnected && resolvedWorkspaceId) {
      redirectedRef.current = true;
      router.replace(
        prepareWorkspaceTab({
          serverId,
          workspaceId: resolvedWorkspaceId,
          target: { kind: "agent", agentId },
        }) as Href,
      );
    }
  }, [agentId, isConnected, resolvedWorkspaceId, router, serverId]);

  useEffect(() => {
    if (redirectedRef.current) {
      return;
    }
    if (!serverId || !agentId || !client || !isConnected) {
      return;
    }

    let cancelled = false;
    void client
      .fetchAgent(agentId)
      .then((result) => {
        if (cancelled || redirectedRef.current) {
          return;
        }
        const cwd = result?.agent?.cwd?.trim();
        const workspaces = useSessionStore.getState().sessions[serverId]?.workspaces;
        const workspaceId = resolveWorkspaceIdByExecutionDirectory({
          workspaces: workspaces?.values(),
          workspaceDirectory: cwd,
        });
        if (!workspaceId && !hasHydratedWorkspaces) {
          return;
        }
        if (workspaceId) {
          redirectedRef.current = true;
          router.replace(
            prepareWorkspaceTab({
              serverId,
              workspaceId,
              target: { kind: "agent", agentId },
            }) as Href,
          );
          return;
        }
        setFailed(true);
        return;
      })
      .catch(() => {
        if (cancelled || redirectedRef.current) {
          return;
        }
        setFailed(true);
      });

    return () => {
      cancelled = true;
    };
  }, [agentId, attempt, client, hasHydratedWorkspaces, isConnected, router, serverId]);

  return (
    <View style={styles.container}>
      <Text style={styles.title}>{hostLabel}</Text>
      <Text accessibilityLiveRegion="polite" style={styles.note}>
        {!isConnected
          ? "Waiting for this host to reconnect…"
          : failed
            ? "This agent or its workspace is unavailable."
            : "Opening agent…"}
      </Text>
      {!isConnected || failed ? <Button onPress={retry}>Retry</Button> : null}
      <Button variant="outline" onPress={openInbox}>
        Go to Inbox
      </Button>
      <Button variant="ghost" onPress={goHome}>Home</Button>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  container: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: theme.spacing[3],
    padding: theme.spacing[4],
    backgroundColor: theme.colors.surface0,
  },
  title: { color: theme.colors.foreground, fontSize: theme.fontSize.base },
  note: { color: theme.colors.foregroundMuted, textAlign: "center" },
}));
