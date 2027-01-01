import { deriveSidebarStateBucket } from "@/utils/sidebar-agent-state";
import { useMemo, useCallback, useSyncExternalStore } from "react";
import { useShallow } from "zustand/shallow";
import { useSessionStore } from "@/stores/session-store";
import type { AgentDirectoryEntry } from "@/types/agent-directory";
import type { Agent } from "@/stores/session-store";
import { getHostRuntimeStore, useHosts } from "@/runtime/host-runtime";

export interface AggregatedAgent extends AgentDirectoryEntry {
  serverId: string;
  serverLabel: string;
}

export interface AggregatedAgentsResult {
  agents: AggregatedAgent[];
  isLoading: boolean;
  isInitialLoad: boolean;
  isRevalidating: boolean;
  refreshAll: () => void;
}

export function useAggregatedAgents(options?: {
  includeArchived?: boolean;
  attentionOnly?: boolean;
  serverId?: string;
}): AggregatedAgentsResult {
  const daemons = useHosts();
  const only = options?.serverId;
  const attentionOnly = options?.attentionOnly;
  const hosts = useMemo(() => only ? daemons.filter((host) => host.serverId === only) : daemons, [daemons, only]);
  const runtime = getHostRuntimeStore();
  const includeArchived = options?.includeArchived ?? false;
  const readLoading = useCallback(
    () =>
      hosts.some(({ serverId }) => {
        const status = runtime.getSnapshot(serverId)?.agentDirectoryStatus ?? "initial_loading";
        return status === "initial_loading" || status === "revalidating";
      }),
    [hosts, runtime],
  );
  const isLoading = useSyncExternalStore(
    (onStoreChange) => runtime.subscribeAll(onStoreChange),
    readLoading,
    readLoading,
  );

  const sessionAgents = useSessionStore(
    useShallow((state) => {
      const result: Record<string, Map<string, Agent> | undefined> = {};
      for (const { serverId } of hosts) {
        result[serverId] = state.sessions[serverId]?.agents;
      }
      return result;
    }),
  );

  const refreshAll = useCallback(() => {
    runtime.refreshAllAgentDirectories();
  }, [runtime]);

  const agents = useMemo(() => {
    const allAgents: AggregatedAgent[] = [];
    const serverLabelById = new Map(
      hosts.map((daemon) => [daemon.serverId, daemon.label] as const),
    );

    // Derive agent directory from all sessions
    for (const [serverId, agents] of Object.entries(sessionAgents)) {
      if (!agents || agents.size === 0) {
        continue;
      }
      const serverLabel = serverLabelById.get(serverId) ?? "Host";
      for (const agent of agents.values()) {
        if (!includeArchived && agent.archivedAt) {
          continue;
        }
        const nextAgent: AggregatedAgent = {
          id: agent.id,
          serverId,
          serverLabel,
          title: agent.title ?? null,
          status: agent.status,
          lastActivityAt: agent.lastActivityAt,
          cwd: agent.cwd,
          provider: agent.provider,
          pendingPermissionCount: agent.pendingPermissions.length,
          requiresAttention: agent.requiresAttention,
          attentionReason: agent.attentionReason,
          attentionTimestamp: agent.attentionTimestamp,
          archivedAt: agent.archivedAt,
          createdAt: agent.createdAt,
          labels: agent.labels,
        };
        if (attentionOnly) {
          const bucket = deriveSidebarStateBucket(nextAgent);
          if (bucket === "done" || bucket === "running") continue;
        }
        allAgents.push(nextAgent);
      }
    }

    if (attentionOnly) return allAgents;
    // Sort by: running agents first, then by most recent activity
    allAgents.sort((left, right) => {
      const leftRunning = left.status === "running";
      const rightRunning = right.status === "running";
      if (leftRunning && !rightRunning) {
        return -1;
      }
      if (!leftRunning && rightRunning) {
        return 1;
      }
      const leftTime = left.lastActivityAt.getTime();
      const rightTime = right.lastActivityAt.getTime();
      return rightTime - leftTime;
    });

    return allAgents;
  }, [hosts, includeArchived, sessionAgents, attentionOnly]);

  return {
    agents,
    isLoading,
    isInitialLoad: isLoading && agents.length === 0,
    isRevalidating: isLoading && agents.length > 0,
    refreshAll,
  };
}
