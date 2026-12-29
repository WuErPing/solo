import { useQueries, useQueryClient } from "@tanstack/react-query";
import { useAppVisible } from "@/hooks/use-app-visible";
import { useIsFocused } from "@/hooks/use-is-focused";
import { useConnectedHostsSnapshot } from "@/hooks/use-connected-hosts";
import { getHostRuntimeStore, useHosts } from "@/runtime/host-runtime";
import { getIdeaLibrary } from "@/stores/local-ideas";
import type { DaemonClient } from "@server/client/daemon-client";
import type { Idea, SchedulerSnapshot, TaskSummary } from "@server/server/schedule/ideas-schemas";
import { countPending, type Task } from "./task-model";

type Overview = { tasks: TaskSummary[]; scheduler?: SchedulerSnapshot | null };

async function overview(client: DaemonClient): Promise<Overview> {
  const caps = client.getLastServerInfoMessage()?.capabilities;
  if (caps?.tasks) {
    const response = await client.schedules.ideas({ action: "overview" });
    if (response.error) throw new Error(response.error);
    return { tasks: response.tasks ?? [], scheduler: response.scheduler };
  }
  // Older hosts still own these records. Do not copy or re-enqueue them.
  const [jobs, loops, ideas] = await Promise.all([
    client.scheduleList(),
    client.loopTemplateList(),
    caps?.ideas ? client.schedules.ideas({ action: "list" }) : undefined,
  ]);
  const issue = jobs.error || loops.error || ideas?.error;
  if (issue) throw new Error(issue);
  return { tasks: [...legacyJobs(jobs), ...legacyLoops(loops), ...legacyIdeas(ideas)] };
}
function legacyJobs(jobs: Awaited<ReturnType<DaemonClient["scheduleList"]>>) {
  const result: TaskSummary[] = [];
  for (const job of jobs.schedules ?? [])
    result.push({
      id: job.id,
      source: "schedule",
      title: job.name || job.prompt.slice(0, 120),
      status: job.status === "active" ? "queued" : job.status,
      cwd: job.cwd ?? "",
      provider: job.target.type === "provider" ? job.target.providerId : "Agent",
      nextAt: job.nextRunAt ?? undefined,
      lastAt: job.lastRunAt ?? undefined,
    });
  return result;
}
function legacyLoops(loops: Awaited<ReturnType<DaemonClient["loopTemplateList"]>>) {
  const result: TaskSummary[] = [];
  for (const item of loops.templates ?? [])
    result.push({
      id: item.id,
      source: "loop",
      title: item.name,
      status: item.latestStatus ?? "unknown",
      cwd: item.cwd,
      provider: item.provider ?? "",
      lastAt: item.lastRunAt,
    });
  return result;
}
function legacyIdeas(ideas: Awaited<ReturnType<DaemonClient["schedules"]["ideas"]>> | undefined) {
  const result: TaskSummary[] = [];
  for (const i of ideas?.ideas ?? []) {
    if (!i.task && !i.runs.length) continue;
    result.push(legacyIdea(i));
  }
  return result;
}
function legacyIdea(i: Idea): TaskSummary {
  const last = i.runs[0];
  return {
    id: i.id,
    source: "idea",
    title: i.title,
    status: i.task?.status ?? "canceled",
    provider: i.task?.plan.provider ?? last?.provider ?? "",
    cwd: i.task?.plan.cwd ?? last?.cwd ?? "",
    lastAt: last?.startedAt,
    lastStatus: last?.status,
    summary: last?.summary,
    nextAt: i.task?.checkAt || i.task?.nextAt,
    detail: i.task?.reason,
  };
}

export function useTasks(home = false) {
  const hosts = useHosts();
  const connected = useConnectedHostsSnapshot(hosts);
  const cache = useQueryClient();
  const focused = useIsFocused();
  const visible = useAppVisible();
  const enabled = visible && focused;
  const queries = useQueries({
    queries: hosts.map(({ serverId }) => {
      const client = getHostRuntimeStore().getClient(serverId);
      const book = getIdeaLibrary(serverId);
      return {
        queryKey: ["tasks", serverId, "overview"],
        initialData: (): Overview | undefined => book ? { tasks: book.tasks() ?? [] } : undefined,
        initialDataUpdatedAt: 0,
        enabled: enabled && !!client && connected.some((h) => h.serverId === serverId),
        staleTime: 5000,
        refetchOnMount: true,
        refetchInterval: home ? 30000 : 10000,
        retry: 1,
        networkMode: "always" as const,
        queryFn: async () => {
          if (!client) throw new Error("Reconnect this host to continue.");
          const data = await overview(client);
          if (client === getHostRuntimeStore().getClient(serverId)) book?.saveTasks(data.tasks);
          return data;
        },
      };
    }),
  });
  const rows: Task[] = [];
  const schedulers: { serverId: string; label: string; snapshot: SchedulerSnapshot }[] = [];
  const issues: string[] = [];
  queries.forEach((q, index) => {
    const host = hosts[index];
    if (q.error) issues.push(host.label + " · " + q.error.message);
    if (q.data?.scheduler && !q.error && connected.some(h => h.serverId === host.serverId)) schedulers.push({serverId: host.serverId, label: host.label, snapshot: q.data.scheduler});
    for (const row of q.data?.tasks ?? []) rows.push({ ...row, host: host.label, serverId: host.serverId });
  });
  return {
    hosts,
    schedulers,
    connected,
    rows,
    count: countPending(rows),
    issues,
    loading: queries.some((q) => q.isLoading),
    refreshing: queries.some((q) => q.isFetching),
    refresh: () => cache.invalidateQueries({ queryKey: ["tasks"] }, { cancelRefetch: false }),
  };
}
