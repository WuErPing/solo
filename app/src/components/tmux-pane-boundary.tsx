import React, { useEffect, useMemo, useState, type ReactNode } from "react";
import { Text, View } from "react-native";
import { useUnistyles } from "react-native-unistyles";
import { shallow } from "zustand/shallow";
import { goHome } from "@/utils/home-navigation";
import { router } from "expo-router";
import { getHostRuntimeStore, useHostAvailability, useHostRuntimeClient, useHostRuntimeIsConnected, useHosts } from "@/runtime/host-runtime";
import { useAppVisible } from "@/hooks/use-app-visible";
import { TmuxPaneVerified } from "@/contexts/tmux-pane-verified";
import { resolveLivePane } from "@/hooks/use-tmux-pane-input";
import { useTmuxAgentStore } from "@/stores/tmux-agent-store";
import { paneKey, recoveryReady, useTmuxRecoveryStore } from "@/stores/tmux-recovery-store";
import { getLastNavigationWorkspaceRouteSelection } from "@/stores/navigation-active-workspace-store";
import { buildHostRootRoute, buildHostWorkspaceRoute } from "@/utils/host-routes";
import { PaneAction, PaneRecoveryActions } from "./tmux-send-feedback";
import { BackHeader } from "./headers/back-header";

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
  // A dashboard selection already has enough metadata to paint the terminal.
  // On cold restore we have only an id, so wait for its live metadata.
  const [result, setResult] = useState<{ key: string; check?: typeof check; error?: string } | undefined>(() => {
    const selected = useTmuxAgentStore.getState().selectedAgent;
    return selected && paneKey(selected) === key ? { key } : undefined;
  });
  const unavailable = ready ? paneUnavailable(Boolean(target), Boolean(host) && availability !== "offline", label) : undefined;
  if (result && (unavailable || result.key !== key)) setResult(undefined);
  const verified = result?.check === check && !result.error;

  useEffect(() => {
    void recoveryReady.then(() => setReady(true));
  }, []);

  useEffect(() => {
    if (!ready || unavailable || !visible || !target || !connected || !client) return;
    let cancelled = false;
    // A restarted tmux server can reuse a pane id. Never resume I/O from
    // a check that belongs to a previous target or connection.
    void resolveLivePane(client, target).then((pane) => {
      if (cancelled) return;
      const selectedAgent = { ...pane, serverId, serverLabel: label };
      if (!shallow(useTmuxAgentStore.getState().selectedAgent, selectedAgent)) {
        useTmuxAgentStore.setState({ selectedAgent });
      }
      setResult({ key, check });
    }).catch((error: unknown) => {
      if (!cancelled) setResult({ key, check, error: error instanceof Error ? error.message : "Pane unavailable" });
    });
    return () => { cancelled = true; };
  }, [ready, unavailable, visible, target, connected, client, serverId, label, key, check]);

  function retry() {
    if (!connected) void getHostRuntimeStore().retryConnection(serverId);
    setResult(undefined);
    setAttempt((count) => count + 1);
  }

  const error = unavailable ?? (result?.check === check ? result.error : undefined);
  const showPane = result?.key === key && !result.error && !unavailable;
  return { showPane, error, verified, key, label, target, host, retry };
}

export function TmuxPaneBoundary({ children }: { children: ReactNode }) {
  const { theme } = useUnistyles();
  const { showPane, error, verified, key, label, target, host, retry } = useVerifiedPane();
  const text = useTmuxRecoveryStore((state) => error ? state.drafts[key]?.text : undefined);

  if (showPane) {
    return <TmuxPaneVerified.Provider key={key} value={verified}>{children}</TmuxPaneVerified.Provider>;
  }

  if (!error) {
    return (
      <View style={{ flex: 1, backgroundColor: theme.colors.background }}>
        <BackHeader title={target?.sessionName} />
        <View style={{ flex: 1, backgroundColor: theme.colors.terminal.background }} />
      </View>
    );
  }

  return (
    <View style={{ flex: 1, padding: 20, justifyContent: "center", alignItems: "center", gap: 8, backgroundColor: theme.colors.background }}>
      {target && <Text style={{ color: theme.colors.foreground }}>{label} · {target.sessionName} · {target.paneId}</Text>}
      <Text accessibilityRole="alert" style={{ color: theme.colors.foregroundMuted, textAlign: "center" }}>{error}</Text>
      {target && <PaneAction label="Retry" onPress={retry} />}
      <PaneRecoveryActions text={text ?? ""} />
      <PaneAction label="Return to project" onPress={() => returnToProject(host?.serverId)} />
      <PaneAction label="Home" onPress={goHome} />
    </View>
  );
}
