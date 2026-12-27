import { useCallback, useSyncExternalStore } from "react";
import { useQueries } from "@tanstack/react-query";
import type { DaemonClient } from "@server/client/daemon-client";
import { getHostRuntimeStore, useHosts } from "@/runtime/host-runtime";
import { normalizeWorkspaceDescriptor, type WorkspaceDescriptor } from "@/stores/session-store";
import { buildProjects, type ProjectHost, type ProjectSummary } from "@/utils/projects";

export const projectsQueryKey = ["projects"] as const;

export interface ProjectHostError {
  serverId: string;
  serverName: string;
  message: string;
}

export interface UseProjectsResult {
  projects: ProjectSummary[];
  hiddenUnsupportedRemoteCount: number;
  hostErrors: ProjectHostError[];
  isLoading: boolean;
  isFetching: boolean;
  offline?: boolean;
  refetch: () => void;
}

interface FetchAllWorkspaceDescriptorsInput {
  client: Pick<DaemonClient, "fetchWorkspaces">;
}

function toErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function fetchAllWorkspaceDescriptors(
  input: FetchAllWorkspaceDescriptorsInput,
): Promise<WorkspaceDescriptor[]> {
  const entries: WorkspaceDescriptor[] = [];
  let cursor: string | null = null;

  const seen = new Set<string>();
  while (true) {
    const payload = await input.client.fetchWorkspaces({
      sort: [{ key: "name", direction: "asc" }],
      page: cursor ? { limit: 200, cursor } : { limit: 200 },
    });
    entries.push(...payload.entries.map((entry) => normalizeWorkspaceDescriptor(entry)));
    if (!payload.pageInfo.hasMore || !payload.pageInfo.nextCursor) {
      break;
    }
    cursor = payload.pageInfo.nextCursor;
    if (seen.has(cursor)) throw new Error("Received a repeated project page");
    seen.add(cursor);
  }

  return entries;
}

export function useProjects(): UseProjectsResult {
  const hosts = useHosts();
  const runtime = getHostRuntimeStore();
  const subscribe = useCallback((notify: () => void) => runtime.subscribeAll(notify), [runtime]);
  // Observe only connection transitions, not heartbeats or agent activity.
  const read = () => hosts.map(({ serverId }) => {
    const snapshot = runtime.getSnapshot(serverId);
    return snapshot?.connectionStatus === "online" ? snapshot.clientGeneration ?? 0 : -1;
  }).join(",");
  const generations = useSyncExternalStore(subscribe, read, read).split(",").map(Number);
  const queries = useQueries({
    queries: hosts.map(({ serverId }, index) => ({
      queryKey: [...projectsQueryKey, serverId, generations[index]],
      enabled: generations[index] !== -1,
      staleTime: 0,
      refetchOnMount: "always",
      queryFn: async () => {
        const client = runtime.getClient(serverId);
        if (!client) throw new Error("Host is not connected");
        return fetchAllWorkspaceDescriptors({ client });
      },
    })),
  });

  const hostErrors: ProjectHostError[] = [];
  const inputs = hosts.map(({ serverId, label }, index): ProjectHost => {
    const query = queries[index];
    if (query?.error) {
      hostErrors.push({ serverId, serverName: label, message: toErrorMessage(query.error) });
    }
    return {
      serverId, serverName: label, isOnline: generations[index] !== -1,
      workspaces: query?.data ?? [],
    };
  });
  return {
    ...buildProjects({ hosts: inputs }),
    hostErrors,
    offline: hosts.length > 0 && inputs.every((host) => !host.isOnline),
    isLoading: queries.some((query) => query.isLoading),
    isFetching: queries.some((query) => query.isFetching),
    refetch: () => {
      inputs.forEach((host, index) => {
        if (host.isOnline) void queries[index]?.refetch({ cancelRefetch: false });
        else void runtime.retryConnection(host.serverId);
      });
    },
  };
}
