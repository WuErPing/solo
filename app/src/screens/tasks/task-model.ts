import type { TaskSummary } from "@server/server/schedule/ideas-schemas";
export type Task = TaskSummary & { serverId: string; host: string };
export const tabs = ["all", "active", "scheduled", "history"] as const;
export type Tab = (typeof tabs)[number];

const ongoing = (s: string) => s === "running" || s === "waiting";
export const pending = (s: string) => ongoing(s) || s === "queued";
export const countPending = (rows: TaskSummary[]) => rows.filter((t) => pending(t.status)).length;
function order(t: Task) {
  if (t.status === "running") return 0;
  if (t.status === "waiting") return 1;
  if (t.status === "queued") return 2;
  if (t.status === "paused") return 3;
  return 4;
}
function timestamp(at?: string) {
  return at ? Date.parse(at) || 0 : 0;
}

export function visibleTasks(rows: Task[], tab: Tab, serverId: string, search: string, provider = "") {
  const q = search.trim().toLowerCase();
  return rows
    .filter((t) => {
      if (serverId && serverId !== t.serverId) return false;
      if (provider && t.provider !== provider) return false;
      if (q && ![t.title, t.cwd, t.provider, t.host].some((v) => v.toLowerCase().includes(q))) return false;
      if (tab === "active") return ongoing(t.status);
      if (tab === "scheduled") return t.status === "queued" || t.status === "paused";
      if (tab === "history") return t.status !== "running" && Boolean(t.lastAt || order(t) === 4);
      return true;
    })
    .sort((a, b) => {
      const newest = timestamp(b.lastAt) - timestamp(a.lastAt);
      const tie =
        a.title.localeCompare(b.title) ||
        a.serverId.localeCompare(b.serverId) ||
        a.source.localeCompare(b.source) ||
        a.id.localeCompare(b.id);
      if (tab === "history") return newest || tie;
      return (
        order(a) - order(b) || (order(a) === 4 ? newest : timestamp(a.nextAt) - timestamp(b.nextAt)) || tie
      );
    });
}
