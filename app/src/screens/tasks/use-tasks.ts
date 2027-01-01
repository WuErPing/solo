import { useState, useEffect } from "react";
import { createHostQueue } from "@/utils/host-queue";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useAppVisible } from "@/hooks/use-app-visible";
import { useIsFocused } from "@/hooks/use-is-focused";
import { useConnectedHostsSnapshot } from "@/hooks/use-connected-hosts";
import { getHostRuntimeStore, useHosts, useHostRuntimeSnapshot, isHostRuntimeConnected } from "@/runtime/host-runtime";
import { getIdeaLibrary } from "@/stores/local-ideas";
import type { DaemonClient } from "@server/client/daemon-client";
import type { Idea, SchedulerSnapshot, TaskSummary } from "@server/server/schedule/ideas-schemas";
import { countPending, type Task } from "./task-model";

const readOverview = createHostQueue(4);
export type Overview = { pendingCount?: number; tasks: TaskSummary[]; scheduler?: SchedulerSnapshot | null };

async function overview(client: DaemonClient, summary: boolean): Promise<Overview> {
  const caps = client.getLastServerInfoMessage()?.capabilities;
  if (caps?.tasks) {
    const response = await client.schedules.ideas({
      action: summary ? "home" : "overview",
      ...(summary && caps.homeEvents && { watchHome: true }),
    });
    if (response.error) throw new Error(response.error);
    return { tasks: response.tasks ?? [], scheduler: response.scheduler, pendingCount: response.pendingCount ?? undefined };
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

function overviewQuery(serverId: string, client: DaemonClient | null, home = false) {
  const summary = home && !!client?.getLastServerInfoMessage?.()?.capabilities?.homeSummary;
  const generation = getHostRuntimeStore().getSnapshot(serverId)?.clientGeneration;
  return {
    queryKey: ["tasks", serverId, home ? "home" : "overview", generation],
    networkMode: "always" as const,
    queryFn: async ({ signal }: { signal: AbortSignal }) => {
      if (!client) throw new Error("Reconnect this host to continue.");
      const data = await readOverview(signal, () => overview(client, summary));
      if (generation !== getHostRuntimeStore().getSnapshot(serverId)?.clientGeneration) {
        throw new Error("Host connection changed.");
      }
      if (!signal.aborted) {
        const book = getIdeaLibrary(serverId, true);
        if (summary) book?.saveHome({ tasks: data.tasks, pendingCount: data.pendingCount });
        else book?.saveTasks(data.tasks);
      }
      return data;
    },
  };
}

// Mounted once per visible host after the first quota card. Never delay Usage
// or invoke the legacy three-request fallback just to annotate a reading.
export function useUsageSchedule(serverId: string, hasCards: boolean, active = true) {
  const host = useHostRuntimeSnapshot(serverId);
  const client = host?.client ?? null;
  const caps = client?.getLastServerInfoMessage()?.capabilities;
  const focused = useIsFocused();
  const visible = useAppVisible();
  const enabled = hasCards && focused && visible && isHostRuntimeConnected(host) && !!caps?.tasks && !!caps.taskControl;
  const query = useQuery({
    ...overviewQuery(serverId, client),
    enabled: enabled && active, staleTime: 5000, refetchInterval: 30000, retry: false,
  });
  return enabled && !query.error ? query.data : undefined;
}

function useHomeEvents(hosts: readonly { serverId: string }[], active: boolean) {
  const cache = useQueryClient();
  useEffect(() => {
    if (!active) return;
    const subscriptions = hosts.map(({ serverId }) => {
      const client = getHostRuntimeStore().getClient(serverId);
      if (!client?.getLastServerInfoMessage()?.capabilities?.homeEvents) return;
      return client.on("tasks/home_changed", () => {
        const queryKey = ["tasks", serverId, "home"];
        void cache.cancelQueries({ queryKey });
        void cache.invalidateQueries({ queryKey });
      });
    });
    return () => subscriptions.forEach(off => off?.());
  }, [cache, active, hosts]);
}

export function useTasks(home = false, filter = "") {
  const hosts = useHosts();
  // Let navigation and the recent workspace paint before opening local
  // databases or scheduling reads across all paired machines.
  const [ready, setReady] = useState(!home);
  useEffect(() => {
    if (ready) return;
    const frame = requestAnimationFrame(() => setReady(true));
    return () => cancelAnimationFrame(frame);
  }, [ready]);
  const selected = !ready ? [] : filter ? hosts.filter(h => h.serverId === filter) : hosts;
  const connected = useConnectedHostsSnapshot(hosts);
  const cache = useQueryClient();
  const focused = useIsFocused();
  const visible = useAppVisible();
  const enabled = visible && focused;
  useHomeEvents(connected, home && enabled && ready);
  const online = new Set(connected.map(h => h.serverId));
  const queries = useQueries({
    queries: selected.map(({ serverId }) => {
      const client = getHostRuntimeStore().getClient(serverId);
      const events = home && client?.getLastServerInfoMessage()?.capabilities?.homeEvents;
      return {
        ...overviewQuery(serverId, client, home),
        initialData: (): Overview | undefined => {
          const book = getIdeaLibrary(serverId, true);
          return book ? (home ? book.home() : undefined) ?? { tasks: book.tasks() ?? [] } : undefined;
        },
        initialDataUpdatedAt: 0,
        enabled: enabled && !!client && online.has(serverId),
        staleTime: 5000,
        refetchOnMount: true,
        refetchInterval: events
          ? (query: { state: { data?: Overview } }) => query.state.data?.pendingCount === 0 ? 90_000 : 30_000
          : home ? 30_000 : 10_000,
        retry: 1,
      };
    }),
  });
  const rows: Task[] = [];
  let count = 0;
  const schedulers: { serverId: string; label: string; snapshot: SchedulerSnapshot }[] = [];
  const issues: string[] = [];
  queries.forEach((q, index) => {
    const host = selected[index];
    if (q.error) issues.push(host.label + " · " + q.error.message);
    if (q.data?.scheduler && !q.error && online.has(host.serverId)) schedulers.push({serverId: host.serverId, label: host.label, snapshot: q.data.scheduler});
    const tasks = q.data?.tasks ?? [];
    count += q.data?.pendingCount ?? countPending(tasks);
    for (const row of tasks) rows.push({ ...row, host: host.label, serverId: host.serverId });
  });
  return {
    hosts,
    schedulers,
    connected,
    rows,
    count,
    issues,
    loading: queries.some((q) => q.isLoading || (q.isFetching && q.dataUpdatedAt === 0)),
    refreshing: queries.some((q) => q.isFetching),
    refresh: () => cache.invalidateQueries({ queryKey: filter ? ["tasks", filter] : ["tasks"] }, { cancelRefetch: false }),
  };
}
