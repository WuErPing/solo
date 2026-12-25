import { useCallback, useEffect, useMemo, useState } from "react";
import { View, Text, Pressable, ScrollView } from "react-native";
import { router } from "expo-router";
import { WorkbenchNav } from "@/components/workbench-nav";
import { useAggregatedAgents } from "@/hooks/use-aggregated-agents";
import { useHosts, useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import {
  getLastNavigationWorkspaceRouteSelection,
  hydrateLastNavigationWorkspaceRouteSelection,
  useIsLastNavigationWorkspaceRouteSelectionLoaded,
} from "@/stores/navigation-active-workspace-store";
import { groupWorkbench, recentWorkspaces } from "@/utils/workbench";
import { formatTimeAgo } from "@/utils/time";
import { shortenPath } from "@/utils/shorten-path";
import {
  buildHostAgentDetailRoute,
  buildHostDashboardRoute,
  buildHostWorkspaceRoute,
} from "@/utils/host-routes";
import { StyleSheet } from "react-native-unistyles";
import { FolderOpen, Smartphone } from "lucide-react-native";
import { SoloLogo } from "@/components/icons/solo-logo";
import { Button } from "@/components/ui/button";
import { MenuHeader } from "@/components/headers/menu-header";
import { useOpenProjectPicker } from "@/hooks/use-open-project-picker";
import { usePanelStore } from "@/stores/panel-store";
import { useSessionStore } from "@/stores/session-store";
import { useHasWorkspaces } from "@/stores/session-store-hooks";
import {
  useIsCompactFormFactor,
  HEADER_INNER_HEIGHT,
  HEADER_INNER_HEIGHT_MOBILE,
  HEADER_TOP_PADDING_MOBILE,
} from "@/constants/layout";
import { TitlebarDragRegion } from "@/components/desktop/titlebar-drag-region";
import { useIsLocalDaemon } from "@/hooks/use-is-local-daemon";
import { PairDeviceModal } from "@/desktop/components/pair-device-modal";

function ProjectWorkbench({ serverId }: { serverId: string }) {
  const hosts = useHosts();
  const online = useHostRuntimeIsConnected(serverId);
  const host = hosts.find((h) => h.serverId === serverId);
  const workspaces = useSessionStore((s) => s.sessions[serverId]?.workspaces);
  const { agents } = useAggregatedAgents();
  const loaded = useIsLastNavigationWorkspaceRouteSelectionLoaded();
  useEffect(() => {
    void hydrateLastNavigationWorkspaceRouteSelection();
  }, []);
  const last = loaded ? getLastNavigationWorkspaceRouteSelection() : null;
  const { groups, first, recent } = useMemo(() => {
    const local = agents.filter((agent) => agent.serverId === serverId);
    const [first, ...recent] = recentWorkspaces(
      Array.from(workspaces?.values() ?? []),
      local,
      last?.serverId === serverId ? last.workspaceId : undefined,
    );
    return { groups: groupWorkbench(local, serverId), first, recent };
  }, [agents, last, serverId, workspaces]);
  const openInbox = useCallback(
    () => router.navigate(buildHostDashboardRoute(serverId)),
    [serverId],
  );
  if (!first) return null;
  return (
    <View style={styles.workbench}>
      <Text style={styles.subtitle}>
        {host?.label ?? "Host"} · {online ? "Online" : "Offline snapshot"}
      </Text>
      <Pressable
        accessibilityRole="button"
        testID="open-project-continue"
        style={styles.continue}
        onPress={() => router.navigate(buildHostWorkspaceRoute(serverId, first.id))}
      >
        <Text style={styles.continueTitle} numberOfLines={2}>
          Continue {first.projectDisplayName || first.name}
        </Text>
        <Text style={styles.continueDetail} numberOfLines={1} ellipsizeMode="middle">
          {first.name} · {shortenPath(first.workspaceDirectory)}
        </Text>
      </Pressable>
      <View style={styles.groupHeader}>
        <Text style={styles.section}>Inbox</Text>
        <Button size="sm" variant="ghost" onPress={openInbox} testID="open-project-inbox">
          View all
        </Button>
      </View>
      <Text style={styles.meta}>
        {groups.needs_input.length} need input · {groups.failed.length} failed ·{" "}
        {groups.running.length} running · {groups.attention.length} unread
      </Text>
      {groups.needs_input.slice(0, 2).map((agent) => (
        <Pressable
          key={agent.id}
          accessibilityRole="button"
          style={styles.item}
          onPress={() => router.navigate(buildHostAgentDetailRoute(serverId, agent.id))}
        >
          <Text style={styles.itemTitle} numberOfLines={1}>
            Review · {agent.title || "New session"}
          </Text>
          <Text style={styles.meta} numberOfLines={1}>
            {shortenPath(agent.cwd)} · {formatTimeAgo(agent.lastActivityAt)}
          </Text>
        </Pressable>
      ))}
      {recent.length > 0 ? <Text style={styles.section}>Recent projects</Text> : null}
      {recent.slice(0, 3).map((workspace) => (
        <Pressable
          key={workspace.id}
          accessibilityRole="button"
          style={styles.item}
          onPress={() => router.navigate(buildHostWorkspaceRoute(serverId, workspace.id))}
        >
          <Text style={styles.itemTitle} numberOfLines={1}>
            {workspace.projectDisplayName} · {workspace.name}
          </Text>
          <Text style={styles.meta} numberOfLines={1} ellipsizeMode="middle">
            {shortenPath(workspace.workspaceDirectory)}
          </Text>
        </Pressable>
      ))}
    </View>
  );
}

export function OpenProjectScreen({ serverId }: { serverId: string }) {
  const openDesktopAgentList = usePanelStore((s) => s.openDesktopAgentList);
  const openProjectPicker = useOpenProjectPicker(serverId);
  const hasHydrated = useSessionStore((s) => s.sessions[serverId]?.hasHydratedWorkspaces ?? false);
  const hasProjects = useHasWorkspaces(serverId);
  const isLocalDaemon = useIsLocalDaemon(serverId);
  const [isPairDeviceOpen, setIsPairDeviceOpen] = useState(false);

  const isCompactLayout = useIsCompactFormFactor();

  useEffect(() => {
    if (!isCompactLayout) {
      openDesktopAgentList();
    }
  }, [isCompactLayout, openDesktopAgentList]);

  const handleOpenPicker = useCallback(() => {
    void openProjectPicker();
  }, [openProjectPicker]);

  const handleOpenPairDevice = useCallback(() => setIsPairDeviceOpen(true), []);
  const handleClosePairDevice = useCallback(() => setIsPairDeviceOpen(false), []);

  return (
    <View style={styles.container}>
      <MenuHeader borderless />
      <ScrollView contentContainerStyle={styles.content}>
        <TitlebarDragRegion />
        {hasProjects ? (
          <ProjectWorkbench serverId={serverId} />
        ) : (
          <>
            <View style={styles.logo}>
              <SoloLogo size={56} />
            </View>
            <View style={styles.headingGroup}>
              <Text style={styles.heading}>What shall we build today?</Text>
              {hasHydrated && !hasProjects ? (
                <Text style={styles.subtitle}>
                  Add a project folder to start running agents on your codebase
                </Text>
              ) : null}
            </View>
          </>
        )}
        <View style={styles.cta}>
          <Button
            variant={hasProjects ? "outline" : "default"}
            leftIcon={FolderOpen}
            onPress={handleOpenPicker}
            testID="open-project-submit"
          >
            Add a project
          </Button>
          {isLocalDaemon ? (
            <Button
              variant="outline"
              leftIcon={Smartphone}
              onPress={handleOpenPairDevice}
              testID="open-project-pair-device"
            >
              Pair device
            </Button>
          ) : null}
        </View>
      </ScrollView>
      <WorkbenchNav serverId={serverId} current="Projects" />
      <PairDeviceModal
        visible={isPairDeviceOpen}
        onClose={handleClosePairDevice}
        testID="open-project-pair-device-modal"
      />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  container: {
    flex: 1,
    backgroundColor: theme.colors.surface0,
    userSelect: "none",
  },
  content: {
    position: "relative",
    flexGrow: 1,
    justifyContent: "center",
    alignItems: "center",
    gap: 0,
    padding: theme.spacing[6],
    paddingBottom: {
      xs: HEADER_INNER_HEIGHT_MOBILE + HEADER_TOP_PADDING_MOBILE + theme.spacing[6],
      md: HEADER_INNER_HEIGHT + theme.spacing[6],
    },
  },
  workbench: { width: "100%", maxWidth: 540, gap: theme.spacing[3] },
  continue: {
    padding: theme.spacing[4],
    gap: theme.spacing[1],
    backgroundColor: theme.colors.accent,
    borderRadius: theme.borderRadius.xl,
  },
  continueTitle: {
    color: theme.colors.accentForeground,
    fontSize: theme.fontSize.xl,
    fontWeight: theme.fontWeight.semibold,
  },
  continueDetail: { color: theme.colors.accentForeground, fontSize: theme.fontSize.sm },
  groupHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  section: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.lg,
    fontWeight: theme.fontWeight.semibold,
  },
  item: {
    padding: theme.spacing[3],
    gap: theme.spacing[1],
    backgroundColor: theme.colors.surface1,
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: theme.borderRadius.lg,
  },
  itemTitle: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.medium,
  },
  meta: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
  logo: {
    marginBottom: theme.spacing[8],
  },
  headingGroup: {
    alignItems: "center",
    gap: theme.spacing[3],
  },
  cta: {
    marginTop: theme.spacing[6],
    flexWrap: "wrap",
    justifyContent: "center",
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  heading: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize["2xl"],
    fontWeight: theme.fontWeight.normal,
    textAlign: "center",
  },
  subtitle: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
    textAlign: "center",
  },
}));
