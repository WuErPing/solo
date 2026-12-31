import type { Href } from "expo-router";
import type { AggregatedAgent } from "@/hooks/use-aggregated-agents";
import { buildHostAgentDetailRoute } from "@/utils/host-routes";
import { deriveSidebarStateBucket } from "@/utils/sidebar-agent-state";
import { WORKBENCH_LABELS } from "@/utils/workbench";
import type { Task } from "./tasks/task-model";

export type AttentionAgent = Pick<AggregatedAgent,
  "serverId" | "serverLabel" | "title" | "id" | "lastActivityAt" | "status" |
  "pendingPermissionCount" | "requiresAttention" | "attentionReason"
>;

type Item = {
  key: string;
  serverId: string;
  host: string;
  title: string;
  reason: string;
  priority: number;
  time: number;
  href: Href;
};

function taskIssue(t: Task) {
  if (t.activity?.warning) return t.activity.warning;
  if (t.status === "running") return;
  const status = t.lastStatus || t.status;
  if (status === "failed" || status === "interrupted") return "Last run " + status;
}

export function homeAttention(agents: AttentionAgent[], tasks: Task[]) {
  const items: Item[] = [];
  for (const a of agents) {
    const group = deriveSidebarStateBucket(a);
    if (group === "done" || group === "running") continue;
    items.push({
      key: JSON.stringify([a.serverId, "agent", a.id]),
      serverId: a.serverId,
      host: a.serverLabel,
      title: a.title || "New session",
      reason: WORKBENCH_LABELS[group],
      priority: group === "needs_input" ? 0 : group === "failed" ? 1 : 2,
      time: a.lastActivityAt.getTime(),
      href: buildHostAgentDetailRoute(a.serverId, a.id),
    });
  }
  for (const task of tasks) {
    const reason = taskIssue(task);
    if (!reason) continue;
    const { serverId, source, id } = task;
    items.push({
      key: JSON.stringify([serverId, source, id]),
      serverId,
      host: task.host,
      title: task.title || "Untitled task",
      reason,
      priority: 1,
      time: Date.parse(task.lastAt ?? "") || 0,
      href: { pathname: "/tasks", params: { serverId, source, focusId: id } },
    });
  }
  return items.sort((a, b) => a.priority - b.priority || b.time - a.time || a.key.localeCompare(b.key));
}
