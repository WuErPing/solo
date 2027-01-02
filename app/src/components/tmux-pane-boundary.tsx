import React, { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { ScrollView, Text, View } from "react-native";
import { useUnistyles } from "react-native-unistyles";
import { shallow } from "zustand/shallow";
import { tmuxText as t } from "@/utils/tmux-text";
import { goHome } from "@/utils/home-navigation";
import { router } from "expo-router";
import { getHostRuntimeStore, useHostAvailability, useHostRuntimeClient, useHostRuntimeIsConnected, useHosts } from "@/runtime/host-runtime";
import { useAppVisible } from "@/hooks/use-app-visible";
import { QueryClientContext } from "@tanstack/react-query";
import { DEFAULT_SCROLLBACK_LINES, tmuxCapturePaneQueryKey } from "@/hooks/use-tmux-capture-pane";
import { initialPaneFrame, paneSnapshot, PaneVerificationError } from "@/hooks/tmux-frame";
import { TmuxPaneVerified, VerifiedPane } from "@/contexts/tmux-pane-verified";
import { resolveLivePane } from "@/hooks/use-tmux-pane-input";
import { useTmuxAgentStore } from "@/stores/tmux-agent-store";
import { paneKey, recoveryReady, useTmuxRecoveryStore } from "@/stores/tmux-recovery-store";
import { getLastNavigationWorkspaceRouteSelection } from "@/stores/navigation-active-workspace-store";
import { buildHostRootRoute, buildHostWorkspaceRoute } from "@/utils/host-routes";
import { LocalPaneDraft } from "./tmux-local-draft";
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
  if (!hasTarget) return t("请选择一个 tmux 窗格", "No saved pane. Choose a pane to continue.");
  if (!connected) return t(`${label} 已离线，草稿保存在本机`, `${label} is offline. Drafts stay on this device.`);
}

function useFastCapture(client: ReturnType<typeof useHostRuntimeClient>) {
  const cache = React.useContext(QueryClientContext);
  return client?.getLastServerInfoMessage?.()?.capabilities?.tmuxDelta ? cache : undefined;
}

function useVerifiedPane() {
  const [ready, setReady] = useState(() => useTmuxRecoveryStore.persist.hasHydrated());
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
  const cache = useFastCapture(client);
  const fast = Boolean(cache);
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
  // The check token changes on client replacement, backgrounding and retries.
  const verified = result?.check === check && !result.error;

  useEffect(() => {
    void recoveryReady.then(() => setReady(true));
  }, []);

  useEffect(() => {
    if (!ready || unavailable || !visible || !target || !connected || !client) return;
    let cancelled = false;
    // A restarted tmux server can reuse a pane id. Never resume I/O from
    // a check that belongs to a previous target or connection.
    const frameKey = [...tmuxCapturePaneQueryKey(serverId, target.paneId, DEFAULT_SCROLLBACK_LINES), key];
    const read = () => fast
      ? initialPaneFrame(client, target, DEFAULT_SCROLLBACK_LINES, cache?.getQueryData<ReturnType<typeof paneSnapshot>>(frameKey)).then((frame) => {
          if (cancelled) return;
          cache?.setQueryData(frameKey, paneSnapshot(frame));
          const selected = useTmuxAgentStore.getState().selectedAgent;
          const pane = frame.pane!;
          return selected && paneKey(selected) === key && selected.currentCmd === pane.currentCmd
            ? { ...selected, ...pane } : { ...pane, resolvingAgent: true };
        })
      : resolveLivePane(client, target);
    // Retry one transient read. A recycled pane ID requires an explicit
    // choice, and an obsolete check must not schedule work on a new client.
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function verify() {
      try {
        return await read();
      } catch (error) {
        if (cancelled || error instanceof PaneVerificationError) throw error;
        await new Promise<void>(resolve => { timer = setTimeout(resolve, 700); });
        if (!cancelled) return read();
      }
    }
    void verify().then((pane) => {
      if (!pane) return;
      if (cancelled) return;
      const selectedAgent = { ...pane, serverId, serverLabel: label };
      if (!shallow(useTmuxAgentStore.getState().selectedAgent, selectedAgent)) {
        useTmuxAgentStore.setState({ selectedAgent });
      }
      setResult({ key, check });
      // A cold restore knows only the pane identity. The first frame is
      // already usable while we resolve wrapped agents such as node → Codex.
      if (fast && "resolvingAgent" in pane && pane.resolvingAgent) {
        void resolveLivePane(client, target).then((live) => {
          if (cancelled || live.currentCmd !== pane.currentCmd) return;
          const current = useTmuxAgentStore.getState().selectedAgent;
          if (current && paneKey(current) === key && current.currentCmd === live.currentCmd) {
            useTmuxAgentStore.setState({ selectedAgent: { ...live, serverId, serverLabel: label } });
          }
        }).catch(() => { /* Metadata is optional. Keep the verified frame. */ });
      }
    }).catch((error: unknown) => {
      if (!cancelled) setResult({ key, check, error: error instanceof PaneVerificationError
        ? t("原窗格已变更或关闭，请重新选择窗格", "Pane changed or closed. Choose a pane to continue.")
        : t("暂时无法连接原窗格，草稿保存在本机", "Could not reconnect to the pane. Your draft is saved locally.") });
    });
    return () => { cancelled = true; clearTimeout(timer); };
  }, [ready, unavailable, visible, target, connected, client, serverId, label, key, check, fast, cache]);

  const retry = useCallback(() => {
    if (!connected) void getHostRuntimeStore().retryConnection(serverId);
    setAttempt((count) => count + 1);
  }, [connected, serverId]);
  // Retain only whether the last verified prompt was private, never its text.
  const [privateKey, setPrivateKey] = useState("");
  const markPrivate = useCallback((sensitive: boolean) => setPrivateKey(sensitive ? key : ""), [key]);
  const connection = useMemo(() => verified && target && client
    ? { target, client, fast, reconnect: retry, markPrivate } : undefined,
  [verified, target, client, fast, retry, markPrivate]);

  const error = unavailable ?? (result?.check === check ? result.error : undefined);
  const showPane = result?.key === key && !result.error && !unavailable;
  return { showPane, error, verified, key, label, target, host, retry, connection, privateKey };
}

export function TmuxPaneBoundary({ children }: { children: ReactNode }) {
  const { theme } = useUnistyles();
  const { showPane, error, verified, key, label, target, host, retry, connection, privateKey } = useVerifiedPane();
  const text = useTmuxRecoveryStore((state) => !showPane ? state.drafts[key]?.text ?? "" : "");

  if (showPane) {
    return <TmuxPaneVerified.Provider key={key} value={verified}>
      <VerifiedPane.Provider value={connection}>
        {children}
      </VerifiedPane.Provider>
    </TmuxPaneVerified.Provider>;
  }

  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.background }}>
      <BackHeader title={target?.sessionName} />
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 20, gap: 10, alignItems: "center" }}>
        {target && <Text style={{ color: theme.colors.foreground }}>{label} · {target.sessionName} · {target.paneId}</Text>}
        <Text accessibilityLiveRegion="polite" style={{ color: theme.colors.foregroundMuted, textAlign: "center" }}>
          {error ?? t("正在恢复连接…", "Reconnecting…")}
        </Text>
        {target && (privateKey === key
          ? <Text style={{ color: theme.colors.foregroundMuted }}>{t("私密输入已暂停", "Private input paused")}</Text>
          : <LocalPaneDraft draftKey={key} />)}
        {error && <>
          {target && <PaneAction label={t("重新连接", "Reconnect")} onPress={retry} />}
          <PaneRecoveryActions text={privateKey === key ? "" : text} />
          <PaneAction label={t("返回项目", "Return to project")} onPress={() => returnToProject(host?.serverId)} />
          <PaneAction label={t("首页", "Home")} onPress={goHome} />
        </>}
      </ScrollView>
    </View>
  );
}
