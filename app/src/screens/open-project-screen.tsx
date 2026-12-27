import { useCallback, useEffect, useMemo, useState } from "react";
import { View, Text, Pressable, FlatList } from "react-native";
import { router } from "expo-router";
import { WorkbenchNav } from "@/components/workbench-nav";
import { useAggregatedAgents } from "@/hooks/use-aggregated-agents";
import { availabilityLabel } from "@/runtime/host-recovery";
import { getHostRuntimeStore, useHosts, useHostAvailability } from "@/runtime/host-runtime";
import { useLastNavigationWorkspaceRouteSelection } from "@/stores/navigation-active-workspace-store";
import { useSidebarCollapsedSectionsStore } from "@/stores/sidebar-collapsed-sections-store";
import { groupWorkbench, recentWorkspaces } from "@/utils/workbench";
import { formatTimeAgo } from "@/utils/time";
import { shortenPath } from "@/utils/shorten-path";
import {
  buildHostAgentDetailRoute,
  buildHostDashboardRoute,
  buildHostWorkspaceRoute,
} from "@/utils/host-routes";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import { ChevronDown, ChevronRight, FolderOpen, Smartphone } from "lucide-react-native";
import { SoloLogo } from "@/components/icons/solo-logo";
import { Button } from "@/components/ui/button";
import { MenuHeader } from "@/components/headers/menu-header";
import { useOpenProjectPicker } from "@/hooks/use-open-project-picker";
import { usePanelStore } from "@/stores/panel-store";
import { useSessionStore } from "@/stores/session-store";
import {
  useWorkspace,
  useWorkspaceStructure,
  type WorkspaceStructureProject,
} from "@/stores/session-store-hooks";
import { useIsCompactFormFactor } from "@/constants/layout";
import { TitlebarDragRegion } from "@/components/desktop/titlebar-drag-region";
import { useIsLocalDaemon } from "@/hooks/use-is-local-daemon";
import { PairDeviceModal } from "@/desktop/components/pair-device-modal";

function ProjectWorkbench({ serverId }: { serverId: string }) {
  const hosts = useHosts();
  const status = useHostAvailability(serverId);
  const label = status === "offline" ? "Offline snapshot" : availabilityLabel[status];
  const host = hosts.find((h) => h.serverId === serverId);
  const workspaces = useSessionStore((s) => s.sessions[serverId]?.workspaces);
  const { agents } = useAggregatedAgents({ serverId });
  const last = useLastNavigationWorkspaceRouteSelection();
  const { groups, first } = useMemo(() => {
    const [first] = recentWorkspaces(
      Array.from(workspaces?.values() ?? []),
      agents,
      last?.serverId === serverId ? last.workspaceId : undefined,
    );
    return { groups: groupWorkbench(agents, serverId), first };
  }, [agents, last, serverId, workspaces]);
  const openInbox = useCallback(
    () => router.navigate(buildHostDashboardRoute(serverId)),
    [serverId],
  );
  if (!first) return null;
  return (
    <View style={styles.workbench}>
      <Text style={styles.subtitle}>
        {host?.label ?? "Host"}{label && " · " + label}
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
      <Text accessibilityRole="header" style={styles.section}>
        All projects
      </Text>
    </View>
  );
}

function WorkspaceLink({
  serverId,
  workspaceId,
  project,
}: {
  serverId: string;
  workspaceId: string;
  project?: WorkspaceStructureProject;
}) {
  const workspace = useWorkspace(serverId, workspaceId);
  if (!workspace) return null;
  return (
    <Pressable
      accessibilityRole="button"
      testID={
        project ? `open-project-row-${project.projectKey}` : `open-project-workspace-${workspaceId}`
      }
      onPress={() => router.navigate(buildHostWorkspaceRoute(serverId, workspaceId))}
      style={({ pressed }) => [styles.link, !project && styles.child, pressed && styles.pressed]}
    >
      <Text style={styles.itemTitle} numberOfLines={1}>
        {project?.projectName ?? workspace.name}
      </Text>
      <Text style={styles.meta} numberOfLines={1} ellipsizeMode="middle">
        {project?.projectKind === "git" ? workspace.name + " · " : ""}
        {shortenPath(workspace.workspaceDirectory)}
      </Text>
    </Pressable>
  );
}

function ProjectRow({
  serverId,
  project,
}: {
  serverId: string;
  project: WorkspaceStructureProject;
}) {
  const { theme } = useUnistyles();
  const collapsed = useSidebarCollapsedSectionsStore((state) =>
    state.collapsedProjectKeys.has(project.projectKey),
  );
  const toggle = useSidebarCollapsedSectionsStore((state) => state.toggleProjectCollapsed);
  const Chevron = collapsed ? ChevronRight : ChevronDown;
  return (
    <View style={styles.project}>
      {project.workspaceKeys.length === 1 ? (
        <WorkspaceLink
          serverId={serverId}
          project={project}
          workspaceId={project.workspaceKeys[0]!}
        />
      ) : (
        <>
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: !collapsed }}
            testID={`open-project-row-${project.projectKey}`}
            style={({ pressed }) => [styles.projectHeader, pressed && styles.pressed]}
            onPress={() => toggle(project.projectKey)}
          >
            <Text style={[styles.itemTitle, styles.flex]} numberOfLines={1}>
              {project.projectName}
            </Text>
            <Text style={styles.meta}>{project.workspaceKeys.length} workspaces</Text>
            <Chevron size={18} color={theme.colors.foregroundMuted} />
          </Pressable>
          {!collapsed &&
            project.workspaceKeys.map((id) => (
              <WorkspaceLink key={id} serverId={serverId} workspaceId={id} />
            ))}
        </>
      )}
    </View>
  );
}

export function OpenProjectScreen({ serverId }: { serverId: string }) {
  const phase = useHostAvailability(serverId);
  const openDesktopAgentList = usePanelStore((s) => s.openDesktopAgentList);
  const openProjectPicker = useOpenProjectPicker(serverId);
  const hasHydrated = useSessionStore((s) => s.sessions[serverId]?.hasHydratedWorkspaces ?? false);
  const { projects } = useWorkspaceStructure(serverId);
  const hasProjects = projects.length > 0;
  const renderProject = useCallback(
    ({ item }: { item: WorkspaceStructureProject }) => (
      <ProjectRow serverId={serverId} project={item} />
    ),
    [serverId],
  );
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

  const addProject = (
    <Button
      variant={hasProjects ? "outline" : "default"}
      size={hasProjects ? "sm" : "md"}
      leftIcon={FolderOpen}
      disabled={phase !== "online"}
      onPress={handleOpenPicker}
      testID="open-project-submit"
    >
      Add a project
    </Button>
  );

  return (
    <View style={styles.container}>
      <MenuHeader
        title={hasProjects || hasHydrated ? `Projects (${projects.length})` : "Projects"}
        rightContent={hasProjects ? addProject : undefined}
      />
      <FlatList
        key={serverId}
        testID="open-project-list"
        contentContainerStyle={[styles.content, !hasProjects && styles.centered]}
        data={projects}
        keyExtractor={(project) => project.projectKey}
        renderItem={renderProject}
        ListHeaderComponent={hasProjects ? <ProjectWorkbench serverId={serverId} /> : undefined}
        ListEmptyComponent={
          <View style={styles.headingGroup}>
            <TitlebarDragRegion />
            <View style={styles.logo}>
              <SoloLogo size={56} />
            </View>
            <Text style={styles.heading}>
              {phase === "offline" ? "Host offline" : phase !== "online" || !hasHydrated
                ? "Loading projects…" : "What shall we build today?"}
            </Text>
            {phase === "online" && hasHydrated ? (
              <Text style={styles.subtitle}>
                Add a project folder to start running agents on your codebase
              </Text>
            ) : null}
            <View style={styles.cta}>
              {phase === "offline" ?
                <Button onPress={() => void getHostRuntimeStore().retryConnection(serverId)}>Retry</Button> :
                addProject}
            </View>
          </View>
        }
        ListFooterComponent={
          isLocalDaemon ? (
            <View style={styles.cta}>
              <Button
                variant="outline"
                leftIcon={Smartphone}
                onPress={handleOpenPairDevice}
                testID="open-project-pair-device"
              >
                Pair device
              </Button>
            </View>
          ) : undefined
        }
      />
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
    flexGrow: 1,
    padding: { xs: theme.spacing[4], md: theme.spacing[6] },
    width: "100%",
    maxWidth: 600,
    alignSelf: "center",
  },
  centered: { justifyContent: "center" },
  workbench: { gap: theme.spacing[3] },
  project: {
    backgroundColor: theme.colors.surface1,
    borderRadius: theme.borderRadius.lg,
    borderWidth: 1,
    borderColor: theme.colors.border,
    marginTop: theme.spacing[3],
    overflow: "hidden",
  },
  projectHeader: {
    padding: theme.spacing[3],
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    minHeight: 50,
  },
  flex: { flex: 1 },
  link: { padding: theme.spacing[3], gap: theme.spacing[1] },
  child: { borderTopWidth: 1, borderTopColor: theme.colors.border, paddingLeft: theme.spacing[6] },
  pressed: { backgroundColor: theme.colors.surface2 },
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
