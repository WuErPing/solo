import { buildHostRootRoute, parseServerIdFromPathname } from "./host-routes";
import { deriveSidebarStateBucket, type SidebarStateBucket } from "./sidebar-agent-state";

export const WORKBENCH_ORDER: readonly SidebarStateBucket[] = [
  "needs_input",
  "failed",
  "running",
  "attention",
  "done",
];
export const WORKBENCH_LABELS: Record<SidebarStateBucket, string> = {
  needs_input: "Needs input",
  failed: "Failed",
  running: "Running",
  attention: "New reply",
  done: "Idle",
};

type WorkItem = Parameters<typeof deriveSidebarStateBucket>[0] & {
  serverId: string;
  lastActivityAt: Date;
};

export function groupWorkbench<T extends WorkItem>(agents: readonly T[], serverId: string | null) {
  const groups: Record<SidebarStateBucket, T[]> = {
    needs_input: [],
    failed: [],
    running: [],
    attention: [],
    done: [],
  };
  for (const agent of agents) {
    if (serverId && serverId !== agent.serverId) continue;
    groups[deriveSidebarStateBucket(agent)].push(agent);
  }
  for (const group of Object.values(groups)) {
    group.sort((a, b) => b.lastActivityAt.getTime() - a.lastActivityAt.getTime());
  }
  return groups;
}

export function recentWorkspaces<T extends { id: string; workspaceDirectory: string }>(
  workspaces: readonly T[],
  agents: readonly { cwd: string; lastActivityAt: Date }[],
  lastId?: string,
): T[] {
  const activity = new Map<string, number>();
  for (const agent of agents) {
    activity.set(agent.cwd, Math.max(activity.get(agent.cwd) ?? 0, agent.lastActivityAt.getTime()));
  }
  const score = (workspace: T) =>
    workspace.id === lastId ? Infinity : (activity.get(workspace.workspaceDirectory) ?? 0);
  return [...workspaces].sort((a, b) => score(b) - score(a));
}

export function resumeHostRoute(serverId: string, route: string | null) {
  return route && parseServerIdFromPathname(route) === serverId
    ? route
    : buildHostRootRoute(serverId);
}
