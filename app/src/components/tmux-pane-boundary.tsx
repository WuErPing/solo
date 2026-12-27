import React, { useEffect, useMemo, useState, type ReactNode } from "react";
import { ActivityIndicator, Text, View } from "react-native";
import { useUnistyles } from "react-native-unistyles";
import { goHome } from "@/utils/home-navigation";
import { router } from "expo-router";
import { getHostRuntimeStore, useHostAvailability, useHostRuntimeClient, useHostRuntimeIsConnected, useHosts } from "@/runtime/host-runtime";
import { useAppVisible } from "@/hooks/use-app-visible";
import { resolveLivePane } from "@/hooks/use-tmux-pane-input";
import { useTmuxAgentStore } from "@/stores/tmux-agent-store";
import { paneKey, recoveryReady, useTmuxRecoveryStore } from "@/stores/tmux-recovery-store";
import { getLastNavigationWorkspaceRouteSelection } from "@/stores/navigation-active-workspace-store";
import { buildHostRootRoute, buildHostWorkspaceRoute } from "@/utils/host-routes";
import { PaneAction, PaneRecoveryActions } from "./tmux-send-feedback";

function returnToProject(serverId?: string) {
  const last = getLastNavigationWorkspaceRouteSelection();
  if (last && last.serverId === serverId) {
    router.replace(buildHostWorkspaceRoute(last.serverId, last.workspaceId));
    return;
  }
  router.replace(serverId ? buildHostRootRoute(serverId) : "/dashboard");
}

function paneUnavailable(hasTarget: boolean, connected: boolean, label: string) {
  if (!hasTarget) return "No saved pane. Choose a pane to continue.";
  if (!connected) return `${label} is offline. Reconnect to resume.`;
}

function useVerifiedPane() {
  const [ready, setReady] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const target = useTmuxRecoveryStore((state) => state.target);
  const serverId = target?.serverId ?? "";
  const key = target ? paneKey(target) : "";
  const host = useHosts().find((profile) => profile.serverId === serverId);
  const label = host?.label ?? "Host";
  const connected = useHostRuntimeIsConnected(serverId);
  const availability = useHostAvailability(serverId);
  const client = useHostRuntimeClient(serverId);
  const visible = useAppVisible();
  const check = useMemo(() => ({ key, client, connected, visible, attempt }),
    [key, client, connected, visible, attempt]);
  const [result, setResult] = useState<{ check: typeof check; error?: string }>();
  const verified = result?.check === check ||
    (!visible && result?.check.key === key && result.check.client === client);

  useEffect(() => {
    void recoveryReady.then(() => setReady(true));
  }, []);

  useEffect(() => {
    if (!ready || !visible || !target || !connected || !client) return;
    let cancelled = false;
    // Validate before mounting either terminal. A pane id alone can be reused
    // by a restarted tmux server. Cancel obsolete reads when the target changes.
    void resolveLivePane(client, target).then((pane) => {
      if (cancelled) return;
      useTmuxAgentStore.setState({ selectedAgent: { ...pane, serverId, serverLabel: label } });
      setResult({ check });
    }).catch((error: unknown) => {
      if (!cancelled) setResult({ check, error: error instanceof Error ? error.message : "Pane unavailable" });
    });
    return () => { cancelled = true; };
  }, [ready, visible, target, connected, client, serverId, label, check]);

  const error = paneUnavailable(Boolean(target), Boolean(host) && availability !== "offline", label)
    ?? (verified ? result?.error : undefined);

  function retry() {
    if (!connected) void getHostRuntimeStore().retryConnection(serverId);
    setResult(undefined);
    setAttempt((count) => count + 1);
  }

  return { ready, error, verified: verified && connected && !!client, key, label, target, host, retry, availability };
}

export function TmuxPaneBoundary({ children }: { children: ReactNode }) {
  const { theme } = useUnistyles();
  const { ready, error, verified, key, label, target, host, retry, availability } = useVerifiedPane();
  const draft = useTmuxRecoveryStore((state) => state.drafts[key]);

  if (ready && !error && verified) {
    return <React.Fragment key={key}>{children}</React.Fragment>;
  }

  return (
    <View style={{ flex: 1, padding: 20, justifyContent: "center", alignItems: "center", gap: 8, backgroundColor: theme.colors.background }}>
      {ready && error ? (
        <>
          {target && <Text style={{ color: theme.colors.foreground }}>{label} · {target.sessionName} · {target.paneId}</Text>}
          <Text accessibilityRole="alert" style={{ color: theme.colors.foregroundMuted, textAlign: "center" }}>{error}</Text>
          {target && <PaneAction label="Retry" onPress={retry} />}
          <PaneRecoveryActions text={draft?.text ?? ""} />
          <PaneAction label="Return to project" onPress={() => returnToProject(host?.serverId)} />
        </>
      ) : (
        <>
          <ActivityIndicator />
          <Text style={{ color: theme.colors.foregroundMuted }}>{availability === "reconnecting" ? "Reconnecting…" : "Checking pane…"}</Text>
        </>
      )}
      <PaneAction label="Home" onPress={goHome} />
    </View>
  );
}
