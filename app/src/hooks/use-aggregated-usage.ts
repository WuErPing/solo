import { useQueries, useQueryClient } from "@tanstack/react-query";
import { useMemo, useCallback, useRef, useSyncExternalStore } from "react";
import type { UsageQuotaSnapshot } from "@server/client/usage-rpc";
import { getHostRuntimeStore, useHosts, isHostRuntimeConnected } from "@/runtime/host-runtime";
import { availabilityLabel, hostAvailability, type HostAvailability } from "@/runtime/host-recovery";
import { useAppVisible } from "@/hooks/use-app-visible";
import { providerRefresh, useUsagePreviews, fetchUsage, refreshUsageSchedule, usageNeedsCompletion, usageQueryKey, usageRefreshInterval, useUsageEvents } from "./use-usage";

export interface AggregatedUsageGroup {
  saved?: boolean;
  refreshProvider?: (provider: string) => Promise<void>;
  serverId: string;
  serverLabel: string;
  snapshots: UsageQuotaSnapshot[];
  errors: Record<string, string>;
  cachedAt: string | null;
}

export interface AggregatedUsageResult {
  groups: AggregatedUsageGroup[];
  configuredHosts: UsageHost[];
  connectedHosts: { serverId: string; serverLabel: string }[];
  isLoading: boolean;
  isInitialLoad: boolean;
  isRevalidating: boolean;
  error: string | null;
  refreshAll: (options?: { forceRefresh?: boolean }) => void;
}

interface UsageHost {
  isConnected: boolean;
  availability: HostAvailability;
  serverId: string;
  serverLabel: string;
  clientGeneration: number;
}

function useUsageHosts(
  hosts: { serverId: string; label: string }[],
): UsageHost[] {
  const lastSnapshot = useRef<UsageHost[]>([]);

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
      const current: UsageHost[] = [];
      for (const host of hosts) {
        const snapshot = store.getSnapshot(host.serverId);
        const availability = hostAvailability(snapshot);
        const suffix = availability === "online" ? "" : availabilityLabel[availability];
        current.push({
          serverId: host.serverId,
          serverLabel: suffix ? host.label + " · " + suffix : host.label,
          availability,
          isConnected: Boolean(snapshot?.client && isHostRuntimeConnected(snapshot)),
          clientGeneration: snapshot?.clientGeneration ?? 0,
        });
      }

      const previous = lastSnapshot.current;
      if (
        previous.length === current.length &&
        previous.every(
          (host, index) =>
            host.serverId === current[index]?.serverId &&
            host.serverLabel === current[index]?.serverLabel &&
            host.availability === current[index]?.availability &&
            host.isConnected === current[index]?.isConnected &&
            host.clientGeneration === current[index]?.clientGeneration,
        )
      ) {
        return previous;
      }

      lastSnapshot.current = current;
      return current;
    },
    () => [],
  );
}

export function useAggregatedUsage(enabled = true): AggregatedUsageResult {
  const hosts = useHosts();
  const queryClient = useQueryClient();
  const forceRefreshRef = useRef(false);

  const configuredHosts = useUsageHosts(hosts);
  const connectedHosts = useMemo(() => configuredHosts.filter((host) => host.isConnected), [configuredHosts]);
  const connectedHostIds = useMemo(
    () => new Set(connectedHosts.map((host) => host.serverId)),
    [connectedHosts],
  );

  const visible = useAppVisible();
  const active = enabled && visible;
  useUsageEvents(connectedHosts, active);
  useUsagePreviews(configuredHosts, active);
  const queries = useQueries({
    queries: hosts.map((host) => ({
      queryKey: usageQueryKey(host.serverId),
      enabled: active && connectedHostIds.has(host.serverId),
      staleTime: 0,
      refetchOnWindowFocus: false,
      refetchInterval: usageRefreshInterval,
      refetchOnMount: usageNeedsCompletion,
      queryFn: ({ signal, client }) => fetchUsage(host.serverId, forceRefreshRef.current, signal, client),
    })),
  });

  const refreshers = useMemo(() => new Map(connectedHosts.map(h =>
    [h.serverId, providerRefresh(queryClient, h.serverId)] as const
  )), [connectedHosts, queryClient]);

  const result = useMemo(() => {
    const groups: AggregatedUsageGroup[] = [];
    let anyError: string | null = null;
    let isLoading = false;
    let isFetching = false;

    for (let i = 0; i < queries.length; i++) {
      const query = queries[i];
      if (!query) continue;

      const host = configuredHosts[i];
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
          serverLabel: host.serverLabel,
          saved: query.data.saved,
          refreshProvider: online && !query.data.saved ? refreshers.get(host.serverId) : undefined,
          snapshots: query.data.snapshots ?? [],
          errors: query.data.errors ?? {},
          cachedAt: query.data.cachedAt ?? null,
        });
      }
    }

    const hasAnyData = groups.some((group) => group.snapshots.length > 0 || Object.keys(group.errors).length > 0);
    const isInitialLoad = isLoading && !hasAnyData;
    const isRevalidating = isFetching && !isInitialLoad;

    return {
      groups,
      isLoading,
      isInitialLoad,
      isRevalidating,
      error: anyError,
    };
  }, [queries, connectedHostIds, configuredHosts, refreshers]);

  const refreshAll = useCallback(
    (options?: { forceRefresh?: boolean }) => {
      if (options?.forceRefresh) {
        forceRefreshRef.current = true;
        for (const host of configuredHosts) {
          if (!host.isConnected) void getHostRuntimeStore().retryConnection(host.serverId);
          else refreshUsageSchedule(queryClient, host.serverId);
        }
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
    [connectedHosts, configuredHosts, queryClient],
  );

  return {
    ...result,
    configuredHosts,
    connectedHosts,
    refreshAll,
  };
}
