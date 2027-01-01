import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  FlatList,
  Keyboard,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
  type LayoutChangeEvent,
} from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import { Clock, Monitor, Plus, RefreshCw, Search, X } from "lucide-react-native";
import { router, useLocalSearchParams } from "expo-router";
import { useQueryClient } from "@tanstack/react-query";
import { WorkbenchNav } from "@/components/workbench-nav";
import { buildHostTmuxDashboardRoute } from "@/utils/host-routes";
import { HostHeader } from "@/components/headers/host-header";
import { ErrorBoundary } from "@/components/error-boundary";
import {
  useAggregatedTmuxAgents,
  type AgentCommandEntry,
  type TmuxAgentOrPane,
} from "@/hooks/use-tmux-agents";
import { useTmuxStatusLines, tmuxStatusLineQueryKey } from "@/hooks/use-tmux-status-lines";
import { beginPaneOpen } from "@/hooks/tmux-frame";
import { useTmuxRecoveryStore } from "@/stores/tmux-recovery-store";
import { DEFAULT_SCROLLBACK_LINES, tmuxCapturePanePanePrefix } from "@/hooks/use-tmux-capture-pane";
import { useTmuxNewSession } from "@/hooks/use-tmux-new-session";
import { useTmuxKillSession } from "@/hooks/use-tmux-kill-session";
import { useTmuxDeleteCommandHistory } from "@/hooks/use-tmux-delete-command-history";
import { useStoreReady } from "@/app/_layout";
import { useTmuxAgentStore } from "@/stores/tmux-agent-store";
import { useConnectedHostsSnapshot } from "@/hooks/use-connected-hosts";
import { useIsFocused } from "@/hooks/use-is-focused";
import { availabilityLabel } from "@/runtime/host-recovery";
import { getHostRuntimeStore, useHostGroupAvailability, useHosts } from "@/runtime/host-runtime";
import { shortenPath } from "@/utils/shorten-path";
import { matchesWorkingDir } from "@/utils/tmux-project-matcher";
import { confirmDialog } from "@/utils/confirm-dialog";
import { DashboardFilters, DashboardTabs } from "./dashboard-filters";
import { HistoryCard, PaneCard } from "./dashboard-cards";
import {
  emptyFilter,
  filterDashboard,
  isAgent,
  itemKey,
  type DashboardFilter,
  type DashboardItem,
  type DashboardTab,
} from "./dashboard-list";

function emptyState(
  tab: DashboardTab,
  offline: boolean,
  filtered: boolean,
  scoped: boolean,
  noPanes: boolean,
) {
  if (offline) return { title: "No saved results", hint: "Connect to a host to load tmux." };
  if (filtered)
    return {
      title: tab === "history" ? "No matching commands" : "No matching panes",
      hint: "Try another search or clear the filters.",
    };
  if (tab === "history")
    return {
      title: "No command history yet.",
      hint: "Agent launch commands appear here when detected.",
    };
  const title = tab === "agents" ? "No agents detected" : "No other panes";
  const hint =
    tab === "agents"
      ? "Start a coding agent in a tmux session to see it here."
      : "Shells, editors and other tools appear here.";
  return {
    title: noPanes ? "No tmux panes detected" : title,
    hint: scoped ? "Clear the project filter to see all folders." : hint,
  };
}

export function TmuxDashboardScreen({ serverId }: { serverId?: string } = {}) {
  const { dir } = useLocalSearchParams<{ dir?: string }>();
  return (
    <ErrorBoundary fallbackLabel="Tmux dashboard encountered an error">
      <TmuxDashboardScreenInner
        key={JSON.stringify([serverId, dir])}
        serverId={serverId}
        dir={dir}
      />
    </ErrorBoundary>
  );
}

// Activity timestamps change on every busy pane. Use them for the initial
// order, then update rows in place until the user refreshes or leaves the tab.
function useDashboardOrder(items: DashboardItem[], focused: boolean) {
  const [keys, setKeys] = useState<string[]>([]);
  const [created, setCreated] = useState<{ serverId: string; sessionName: string }>();
  const ordered = useMemo(() => {
    const remaining = new Map(items.map(item => [itemKey(item), item]));
    const rows: DashboardItem[] = [];
    for (const key of keys) {
      const item = remaining.get(key);
      if (item) {
        rows.push(item);
        remaining.delete(key);
      }
    }
    const changed = remaining.size > 0 || rows.length !== keys.length;
    rows.push(...remaining.values());
    // A new session may not be present until a later scan.
    const index = created ? rows.findIndex(item => "paneId" in item &&
      item.serverId === created.serverId && item.sessionName === created.sessionName) : -1;
    if (index > 0) rows.unshift(...rows.splice(index, 1));
    return { rows, changed, revealed: index >= 0 };
  }, [items, keys, created]);
  if (!focused && keys.length) setKeys([]);
  if (focused && (ordered.changed || ordered.revealed)) setKeys(ordered.rows.map(itemKey));
  if (created && (!focused || ordered.revealed)) setCreated(undefined);
  return { rows: ordered.rows, reset: () => setKeys([]), setCreated };
}

function TmuxDashboardScreenInner({ serverId, dir }: { serverId?: string; dir?: string }) {
  const { theme } = useUnistyles();
  const storeReady = useStoreReady();
  const allHosts = useHosts();
  const hosts = useMemo(
    () => (serverId ? allHosts.filter((host) => host.serverId === serverId) : allHosts),
    [allHosts, serverId],
  );
  const connected = useConnectedHostsSnapshot(hosts);
  const online = connected.length > 0;
  const availability = useHostGroupAvailability(hosts);
  const offline = availability === "offline";
  const focused = useIsFocused();
  // A history launch can finish after the user switches hosts or leaves this screen.
  const active = useRef(focused);
  useEffect(() => {
    active.current = focused;
    return () => { active.current = false; };
  }, [focused]);
  const list = useRef<FlatList<DashboardItem>>(null);
  const queryClient = useQueryClient();
  const { agents, otherPanes, commandHistory, isLoading, isInitialLoad, error, refreshAll } =
    useAggregatedTmuxAgents({ serverId, enabled: focused });
  const { createSession, isLoading: isCreating, error: createError } = useTmuxNewSession();
  const { killSession, isLoading: closing, error: closeError } = useTmuxKillSession(focused, serverId);
  const { deleteCommand, isLoading: deleting, error: deleteError } = useTmuxDeleteCommandHistory();
  const [selectedTab, setSelectedTab] = useState<DashboardTab | null>(null);
  const [filters, setFilters] = useState<Partial<Record<DashboardTab, DashboardFilter>>>({});
  const [showNewSessionInput, setShowNewSessionInput] = useState(false);
  const [newSessionName, setNewSessionName] = useState("");
  const [columns, setColumns] = useState(1);
  const setSelectedAgent = useTmuxAgentStore((s) => s.setSelectedAgent);
  const [chosenHost, setChosenHost] = useState<string | null>(null);
  const targetServerId = connected.find(
    (host) => host.serverId === (serverId ?? chosenHost),
  )?.serverId;
  const canCreate = online && storeReady && !isInitialLoad;
  const createDisabled = !targetServerId || isCreating || !newSessionName.trim();

  const toggleNewSession = () => {
    if (!showNewSessionInput) {
      setChosenHost(hosts.length === 1 ? hosts[0].serverId : null);
      list.current?.scrollToOffset({ offset: 0, animated: false });
    }
    setShowNewSessionInput(!showNewSessionInput);
  };

  const clearProject = () => {
    router.replace(serverId ? buildHostTmuxDashboardRoute(serverId) : "/tmux-dashboard");
  };

  const [retrying, setRetrying] = useState(false);
  const retry = async () => {
    if (retrying) return;
    setRetrying(true);
    try {
      await Promise.allSettled(
        hosts.map((host) => getHostRuntimeStore().retryConnection(host.serverId)),
      );
    } finally {
      setRetrying(false);
    }
  };

  // Expo Router already decodes the project path. History is host-wide.
  const lists = useMemo(
    () => ({
      agents: dir ? agents.filter((p) => matchesWorkingDir(p.workingDir, dir)) : agents,
      "other-panes": dir
        ? otherPanes.filter((p) => matchesWorkingDir(p.workingDir, dir))
        : otherPanes,
      history: commandHistory,
    }),
    [agents, otherPanes, commandHistory, dir],
  );
  const tab =
    selectedTab ??
    (lists.agents.length
      ? "agents"
      : lists["other-panes"].length
        ? "other-panes"
        : !dir && commandHistory.length
          ? "history"
          : "agents");
  const filter = filters[tab] ?? emptyFilter;
  const { rows: items, reset: resetOrder, setCreated } = useDashboardOrder(lists[tab], focused);
  const result = useMemo(() => filterDashboard(items, filter), [items, filter]);
  const [visibleIndices, setVisibleIndices] = useState<number[]>();
  const onViewableItemsChanged = useCallback(({ viewableItems }: { viewableItems: { index?: number | null }[] }) => {
    const indices = viewableItems.flatMap(v => v.index == null ? [] : [v.index]);
    setVisibleIndices(prev => prev?.length === indices.length && indices.every((n, i) => prev[i] === n) ? prev : indices);
  }, []);
  const activeAgents = useMemo(() => (visibleIndices
    ? visibleIndices.flatMap(index => result.rows[index] ? [result.rows[index]] : [])
    : result.rows.slice(0, 8)).filter(isAgent), [result.rows, visibleIndices]);
  const statusLines = useTmuxStatusLines(focused && online ? activeAgents : []);
  const titles = new Map(statusLines.map((s) => [s.serverId + ":" + s.sessionName, s.statusRight]));
  const projectScoped = Boolean(dir) && (tab !== "history" || showNewSessionInput);
  const loading = !storeReady || (online && isInitialLoad) || (!online && !offline && !items.length);
  const actionError =
    (showNewSessionInput || tab === "history" ? createError : null) ||
    (tab === "history" ? deleteError : closeError);
  useEffect(() => {
    if (actionError) list.current?.scrollToOffset({ offset: 0, animated: true });
  }, [actionError]);

  // The daemon also refreshes its launch history on the first scan.
  useEffect(() => {
    if (focused && online) refreshAll();
  }, [focused, online, refreshAll]);

  const changeTab = (next: DashboardTab) => {
    Keyboard.dismiss();
    if (next === tab) list.current?.scrollToOffset({ offset: 0, animated: true });
    setSelectedTab(next);
  };

  const handleCreateSession = async () => {
    const name = newSessionName.trim();
    if (!targetServerId || !name || isCreating) return;
    const sessionName = await createSession(targetServerId, { name, workingDir: dir || undefined });
    if (sessionName && active.current) {
      setCreated({ serverId: targetServerId, sessionName });
      setShowNewSessionInput(false);
      setNewSessionName("");
      setSelectedTab("other-panes");
      setFilters((prev) => ({ ...prev, "other-panes": emptyFilter }));
      refreshAll();
    }
  };

  const openPane = (item: TmuxAgentOrPane, xterm: boolean) => {
    setSelectedAgent(item);
    const target = useTmuxRecoveryStore.getState().target;
    if (target) beginPaneOpen(getHostRuntimeStore().getClient(item.serverId), target, DEFAULT_SCROLLBACK_LINES);
    router.push(xterm ? "/tmux-pane-xterm" : "/tmux-pane");
  };

  const runCommand = async (entry: AgentCommandEntry) => {
    const confirmed = await confirmDialog({
      title: "Run Command",
      message: `Start a new tmux session on ${entry.serverLabel}?\n\n${entry.launchCmd}`,
      confirmLabel: "Run",
    });
    if (!confirmed || !active.current) return;
    const sessionName = await createSession(entry.serverId, {
      name: `${entry.agentName}-${Date.now()}`,
      command: entry.launchCmd,
    });
    if (sessionName && active.current) {
      setCreated({ serverId: entry.serverId, sessionName });
      refreshAll();
      if (dir) clearProject();
      setSelectedTab("agents");
      setFilters((prev) => ({ ...prev, agents: emptyFilter }));
    }
  };

  const closeSession = async (item: TmuxAgentOrPane) => {
    const confirmed = await confirmDialog({
      title: "Close Session",
      message: `Close "${item.sessionName}" on ${item.serverLabel}? This stops every window and pane in this session.`,
      confirmLabel: "Close",
      destructive: true,
    });
    if (!confirmed) return;
    if (await killSession(item)) {
      queryClient.removeQueries({
        queryKey: tmuxStatusLineQueryKey(item.serverId, item.sessionName),
      });
      queryClient.removeQueries({
        queryKey: tmuxCapturePanePanePrefix(item.serverId, item.paneId),
      });
    }
    refreshAll();
  };

  const removeCommand = async (entry: AgentCommandEntry) => {
    const confirmed = await confirmDialog({
      title: "Delete Command",
      message: `Remove this command from history on ${entry.serverLabel}? A running command may be detected again.\n\n${entry.launchCmd}`,
      confirmLabel: "Delete",
      destructive: true,
    });
    if (confirmed && (await deleteCommand(entry.serverId, entry.launchCmd))) refreshAll();
  };

  const measure = useCallback((event: LayoutChangeEvent) => {
    const width = event.nativeEvent.layout.width;
    setColumns(Math.max(1, Math.min(3, Math.floor(width / 350))));
  }, []);

  const onlineHosts = useMemo(() => new Set(connected.map((host) => host.serverId)), [connected]);
  const renderRow = ({ item }: { item: DashboardItem }) => (
    <View style={{ width: `${100 / columns}%`, padding: 5 }}>
      {"paneId" in item ? (
        <PaneCard
          pane={item}
          showHost={!serverId}
          statusRight={titles.get(item.serverId + ":" + item.sessionName)}
          onOpen={openPane}
          onClose={closeSession}
          closing={closing || !onlineHosts.has(item.serverId)}
        />
      ) : (
        <HistoryCard
          entry={item}
          onRun={runCommand}
          onDelete={removeCommand}
          running={isCreating || !onlineHosts.has(item.serverId)}
          deleting={deleting || !onlineHosts.has(item.serverId)}
        />
      )}
    </View>
  );

  const { title: emptyTitle, hint } = emptyState(
    tab,
    !online && !items.length,
    result.filtered,
    projectScoped,
    !agents.length && !otherPanes.length,
  );
  const EmptyIcon = result.filtered ? Search : tab === "history" ? Clock : Monitor;

  return (
    <View style={styles.container} onLayout={measure}>
      <HostHeader
        serverId={serverId}
        title="Tmux"
        rightContent={
          canCreate && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="New tmux session"
              accessibilityState={{ expanded: showNewSessionInput }}
              style={({ pressed }) => [styles.button, styles.primary, pressed && styles.dim]}
              onPress={toggleNewSession}
            >
              <Plus size={16} color={theme.colors.primaryForeground} />
              <Text style={styles.buttonText}>New</Text>
            </Pressable>
          )
        }
      />

      {storeReady && !online && availability !== "silent" && (
        <View style={styles.scope}>
          <Text style={[styles.label, styles.flex]} numberOfLines={1}>
            {!offline ? availabilityLabel[availability] : !hosts.length ? "No paired hosts" : serverId ? "Host offline" : "No hosts online"}
          </Text>
          {offline && hosts.length > 0 && (
            <Pressable
              accessibilityRole="button"
              style={styles.button}
              onPress={retry}
              disabled={retrying}
            >
              <RefreshCw size={16} color={theme.colors.foreground} />
              <Text style={styles.label}>{retrying ? "Retrying…" : "Retry"}</Text>
            </Pressable>
          )}
        </View>
      )}
      {loading ? (
        <View style={styles.center}>
          <Text style={styles.hint}>Scanning tmux panes...</Text>
        </View>
      ) : (
        <>
          <DashboardTabs
            counts={{
              agents: lists.agents.length,
              "other-panes": lists["other-panes"].length,
              history: commandHistory.length,
            }}
            selected={tab}
            onSelect={changeTab}
          />
          <FlatList
            ref={list}
            ListHeaderComponent={
              <View style={styles.controls}>
                {showNewSessionInput && !serverId ? (
                  <ScrollView
                    horizontal
                    style={styles.hostPicker}
                    keyboardShouldPersistTaps="handled"
                  >
                    {connected.map((host) => (
                      <Pressable
                        key={host.serverId}
                        accessibilityRole="button"
                        accessibilityState={{ selected: targetServerId === host.serverId }}
                        style={[styles.button, targetServerId === host.serverId && styles.primary]}
                        onPress={() => setChosenHost(host.serverId)}
                      >
                        <Text
                          style={
                            targetServerId === host.serverId ? styles.buttonText : styles.label
                          }
                        >
                          {host.serverLabel}
                        </Text>
                      </Pressable>
                    ))}
                  </ScrollView>
                ) : null}
                {showNewSessionInput && (
                  <View style={styles.sessionRow}>
                    <TextInput
                      style={styles.sessionInput}
                      placeholder="session name"
                      accessibilityLabel="Session name"
                      placeholderTextColor={theme.colors.foregroundMuted}
                      value={newSessionName}
                      onChangeText={setNewSessionName}
                      autoCapitalize="none"
                      autoCorrect={false}
                      autoFocus
                      onSubmitEditing={handleCreateSession}
                    />
                    <Pressable
                      style={[styles.button, styles.primary, createDisabled && styles.dim]}
                      accessibilityRole="button"
                      onPress={handleCreateSession}
                      disabled={createDisabled}
                    >
                      <Text style={styles.buttonText}>{isCreating ? "..." : "Create"}</Text>
                    </Pressable>
                    <Pressable
                      style={styles.button}
                      accessibilityRole="button"
                      onPress={() => {
                        setShowNewSessionInput(false);
                        setNewSessionName("");
                      }}
                    >
                      <Text style={styles.label}>Cancel</Text>
                    </Pressable>
                  </View>
                )}
                {projectScoped && (
                  <View style={styles.scope} testID="tmux-project-scope">
                    <Text
                      style={[styles.label, styles.flex]}
                      numberOfLines={1}
                      ellipsizeMode="middle"
                    >
                      {shortenPath(dir)}
                    </Text>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel="Clear project filter"
                      style={styles.button}
                      onPress={clearProject}
                    >
                      <X size={18} color={theme.colors.foregroundMuted} />
                    </Pressable>
                  </View>
                )}
                {error || actionError ? (
                  <Text accessibilityRole="alert" style={styles.error}>
                    {actionError || error}
                  </Text>
                ) : null}
                {(items.length > 0 || result.filtered) && (
                  <DashboardFilters
                    key={tab}
                    tab={tab}
                    filter={filter}
                    result={result}
                    total={items.length}
                    onChange={(next) => {
                      setSelectedTab(tab);
                      setFilters((prev) => ({ ...prev, [tab]: next }));
                    }}
                  />
                )}
              </View>
            }
            key={`${tab}-${columns}`}
            testID="tmux-results"
            data={result.rows}
            keyExtractor={itemKey}
            onViewableItemsChanged={onViewableItemsChanged}
            numColumns={columns}
            renderItem={renderRow}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="on-drag"
            contentContainerStyle={styles.list}
            refreshing={isLoading}
            onRefresh={async () => {
              await refreshAll();
              if (active.current) resetOrder();
            }}
            ListEmptyComponent={
              <View style={styles.center}>
                <EmptyIcon size={32} color={theme.colors.foregroundMuted} />
                <Text style={styles.emptyTitle}>{emptyTitle}</Text>
                <Text style={styles.hint}>{hint}</Text>
                {!result.filtered && online && (
                  <View style={styles.actions}>
                    {canCreate && !showNewSessionInput && (
                      <Pressable
                        accessibilityRole="button"
                        style={[styles.button, styles.primary]}
                        onPress={toggleNewSession}
                      >
                        <Plus size={16} color={theme.colors.primaryForeground} />
                        <Text style={styles.buttonText}>New tmux</Text>
                      </Pressable>
                    )}
                    <Pressable
                      accessibilityRole="button"
                      style={styles.button}
                      onPress={refreshAll}
                    >
                      <RefreshCw size={16} color={theme.colors.foreground} />
                      <Text style={styles.label}>Refresh</Text>
                    </Pressable>
                  </View>
                )}
              </View>
            }
          />
        </>
      )}
      {serverId ? <WorkbenchNav serverId={serverId} current="Tmux" /> : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  container: { flex: 1, backgroundColor: theme.colors.surface1 },
  flex: { flex: 1, minWidth: 0 },
  list: { flexGrow: 1, paddingHorizontal: 7, paddingBottom: 18 },
  controls: { marginHorizontal: -7, paddingBottom: 7 },
  center: { flex: 1, alignItems: "center", justifyContent: "center", padding: 20, gap: 10 },
  emptyTitle: {
    color: theme.colors.foreground,
    fontSize: 17,
    fontWeight: "600",
    textAlign: "center",
  },
  hint: { color: theme.colors.foregroundMuted, fontSize: 14, textAlign: "center", maxWidth: 310 },
  error: {
    color: theme.colors.destructive,
    fontSize: 14,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  hostPicker: { flexGrow: 0, maxHeight: 48, paddingHorizontal: 12 },
  sessionRow: { flexDirection: "row", alignItems: "center", gap: 6, padding: 10 },
  sessionInput: {
    flex: 1,
    minWidth: 0,
    minHeight: 44,
    paddingHorizontal: 12,
    fontSize: 14,
    color: theme.colors.foreground,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface0,
    borderWidth: 1,
    borderRadius: 10,
  },
  actions: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    marginTop: 8,
    justifyContent: "center",
  },
  scope: { flexDirection: "row", alignItems: "center", paddingHorizontal: 14 },
  button: {
    minHeight: 40,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 5,
    borderRadius: 10,
    paddingHorizontal: 12,
  },
  primary: { backgroundColor: theme.colors.primary },
  buttonText: { color: theme.colors.primaryForeground, fontSize: 14, fontWeight: "600" },
  label: { color: theme.colors.foreground, fontSize: 14, fontWeight: "500" },
  dim: { opacity: 0.55 },
}));
