import { useQueries, useQueryClient } from "@tanstack/react-query";
import { useMemo, useCallback, useRef, useSyncExternalStore } from "react";
import type { UsageQuotaSnapshot } from "@server/client/usage-rpc";
import { getHostRuntimeStore, useHosts, isHostRuntimeConnected } from "@/runtime/host-runtime";
import { fetchUsage, usageQueryKey } from "./use-usage";

export interface AggregatedUsageGroup {
  serverId: string;
  serverLabel: string;
  snapshots: UsageQuotaSnapshot[];
  errors: Record<string, string>;
  cachedAt: string | null;
}

export interface AggregatedUsageResult {
  groups: AggregatedUsageGroup[];
  configuredHosts: { serverId: string; serverLabel: string; isConnected: boolean }[];
  connectedHosts: { serverId: string; serverLabel: string }[];
  isLoading: boolean;
  isInitialLoad: boolean;
  isRevalidating: boolean;
  error: string | null;
  refreshAll: (options?: { forceRefresh?: boolean }) => void;
}

interface ConnectedHost {
  serverId: string;
  serverLabel: string;
  clientGeneration: number;
}

function useConnectedHostsSnapshot(
  hosts: { serverId: string; label: string }[],
): ConnectedHost[] {
  const lastSnapshot = useRef<ConnectedHost[]>([]);

  const subscribe = useCallback(
    (callback: () => void) => {
      const store = getHostRuntimeStore();
      const unsubscribes = hosts.map((host) => store.subscribe(host.serverId, callback));
      return () => unsubscribes.forEach((unsub) => unsub());
    },
    [hosts],
  );

  return useSyncExternalStore(
    subscribe,
    () => {
      const store = getHostRuntimeStore();
      const connected: ConnectedHost[] = [];
      for (const host of hosts) {
        const snapshot = store.getSnapshot(host.serverId);
        if (snapshot?.client && isHostRuntimeConnected(snapshot)) {
          connected.push({
            serverId: host.serverId,
            serverLabel: host.label,
            clientGeneration: snapshot.clientGeneration,
          });
        }
      }

      const previous = lastSnapshot.current;
      if (
        previous.length === connected.length &&
        previous.every(
          (host, index) =>
            host.serverId === connected[index]?.serverId &&
            host.serverLabel === connected[index]?.serverLabel &&
            host.clientGeneration === connected[index]?.clientGeneration,
        )
      ) {
        return previous;
      }

      lastSnapshot.current = connected;
      return connected;
    },
    () => [],
  );
}

export function useAggregatedUsage(): AggregatedUsageResult {
  const hosts = useHosts();
  const queryClient = useQueryClient();
  const forceRefreshRef = useRef(false);

  const connectedHosts = useConnectedHostsSnapshot(hosts);
  const connectedHostIds = useMemo(
    () => new Set(connectedHosts.map((host) => host.serverId)),
    [connectedHosts],
  );

  const configuredHosts = useMemo(
    () =>
      hosts.map((host) => ({
        serverId: host.serverId,
        serverLabel: host.label,
        isConnected: connectedHostIds.has(host.serverId),
      })),
    [hosts, connectedHostIds],
  );

  const queries = useQueries({
    queries: hosts.map((host) => ({
      queryKey: usageQueryKey(host.serverId),
      enabled: connectedHostIds.has(host.serverId),
      staleTime: 30_000,
      queryFn: ({ signal }) => fetchUsage(host.serverId, forceRefreshRef.current, signal),
    })),
  });

  const result = useMemo(() => {
    const groups: AggregatedUsageGroup[] = [];
    let anyError: string | null = null;
    let isLoading = false;
    let isFetching = false;

    for (let i = 0; i < queries.length; i++) {
      const query = queries[i];
      if (!query) continue;

      const host = hosts[i];
      if (!host) continue;

      if (query.isLoading) {
        isLoading = true;
      }
      if (query.isFetching) {
        isFetching = true;
      }
      const online = connectedHostIds.has(host.serverId);
      // Disabled queries retain errors as well as data. Keep the last good
      // snapshot, but don't report a retired connection as a current failure.
      if (online && !anyError) {
        anyError = query.error?.message ?? query.data?.error ?? null;
      }
      if (query.data) {
        groups.push({
          serverId: host.serverId,
          serverLabel: online ? host.label : `${host.label} · Offline`,
          snapshots: query.data.snapshots ?? [],
          errors: query.data.errors ?? {},
          cachedAt: query.data.cachedAt ?? null,
        });
      }
    }

    const hasAnyData = groups.some((group) => group.snapshots.length > 0);
    const isInitialLoad = isLoading && !hasAnyData;
    const isRevalidating = isFetching && !isLoading && hasAnyData;

    return {
      groups,
      isLoading,
      isInitialLoad,
      isRevalidating,
      error: anyError,
    };
  }, [queries, hosts, connectedHostIds]);

  const refreshAll = useCallback(
    (options?: { forceRefresh?: boolean }) => {
      if (options?.forceRefresh) {
        forceRefreshRef.current = true;
      }
      // Re-enabling a host may already have started a fetch. Only a user
      // refresh should supersede an in-flight read.
      const invalidations = connectedHosts.map((host) =>
        queryClient.invalidateQueries(
          { queryKey: usageQueryKey(host.serverId) },
          { cancelRefetch: options?.forceRefresh === true },
        ),
      );
      void Promise.all(invalidations).finally(() => {
        forceRefreshRef.current = false;
      });
    },
    [connectedHosts, queryClient],
  );

  return {
    ...result,
    configuredHosts,
    connectedHosts,
    refreshAll,
  };
}
