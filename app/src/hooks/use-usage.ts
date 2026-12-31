import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import type { DaemonClient } from "@server/client/daemon-client";
import { useAppVisible } from "@/hooks/use-app-visible";
import { useCallback, useEffect, useMemo, useRef } from "react";
import type { UsageQuotaListPayload, UsageQuotaSnapshot } from "@server/client/usage-rpc";
import {
  getHostRuntimeStore,
  isHostRuntimeConnected,
  useHostRuntimeClient,
  useHostRuntimeIsConnected,
} from "@/runtime/host-runtime";

export interface UsageResult {
  snapshots: UsageQuotaSnapshot[];
  errors: Record<string, string>;
  cachedAt: string | null;
  isLoading: boolean;
  isInitialLoad: boolean;
  isRevalidating: boolean;
  error: string | null;
  refreshAll: (options?: { forceRefresh?: boolean }) => void;
}

export function usageQueryKey(serverId: string | null): readonly string[] {
  return ["usage", serverId ?? ""];
}

type UsageData = ReturnType<typeof usageData>;
type UsageQuery = { state: { data: UsageData | undefined } };

function usageData(payload: UsageQuotaListPayload, generation: number) {
  return {
    generation,
    partial: payload.partial === true,
    snapshots: payload.snapshots ?? [],
    errors: payload.errors ?? {},
    cachedAt: payload.cachedAt ?? null,
    error: payload.error ?? null,
  };
}

// The dashboard normally reuses its cached list on mount. Resume a read
// interrupted after a preview so missing providers can finish loading.
export function usageNeedsCompletion({ state }: UsageQuery): boolean {
  return state.data?.partial === true;
}

// The host owns the shared provider cache. Periodic reads do not force every
// integration to run, and an expired window is never reused by the host.
export function usageRefreshInterval({ state }: UsageQuery): number {
  const now = Date.now();
  let delay = 60_000;
  for (const snapshot of state.data?.snapshots ?? []) {
    for (const quota of snapshot.quotas) {
      const reset = quota.resetAt ? Date.parse(quota.resetAt) : NaN;
      // Older hosts report second precision. Allow the final fractional
      // second to pass and ignore already elapsed resets on stale hosts.
      if (reset > now) delay = Math.min(delay, reset - now + 1_000);
    }
  }
  return delay;
}

export function useUsageEvents(hosts: readonly { serverId: string }[], enabled: boolean) {
  const queryClient = useQueryClient();
  const previous = useRef(new Map<string, DaemonClient>());
  useEffect(() => {
    const live = new Map<string, DaemonClient>();
    const dispose: (() => void)[] = [];
    if (enabled) {
      for (const { serverId } of hosts) {
        const client = getHostRuntimeStore().getClient(serverId);
        if (!client) continue;
        live.set(serverId, client);
        const queryKey = usageQueryKey(serverId);
        const old = previous.current.get(serverId);
        const generation = getHostRuntimeStore().getSnapshot(serverId)?.clientGeneration;
        if (old && old !== client && queryClient.getQueryData<UsageData>(queryKey)?.generation !== generation) {
          void queryClient.invalidateQueries({ queryKey }, { cancelRefetch: false });
        }
        dispose.push(client.on("usage/quota/changed", () => {
          // An initial read has no cached data yet, so invalidation alone
          // would reuse the pre-completion request.
          void queryClient.cancelQueries({ queryKey });
          void queryClient.invalidateQueries({ queryKey });
        }));
      }
    }
    previous.current = live;
    return () => dispose.forEach((unsubscribe) => unsubscribe());
  }, [enabled, hosts, queryClient]);
}

// A host can switch between direct and relay clients without changing its
// query key. Resolve the client at request time, including on React Query retries.
export async function fetchUsage(
  serverId: string | null, forceRefresh: boolean, signal: AbortSignal, queryClient: QueryClient,
) {
  const store = getHostRuntimeStore();
  const liveClient = () => {
    const snapshot = serverId ? store.getSnapshot(serverId) : null;
    const client = snapshot?.client;
    return client && isHostRuntimeConnected(snapshot) && client.getConnectionState().status === "connected"
      ? { client, generation: snapshot.clientGeneration }
      : null;
  };
  let active = liveClient();
  if (!active) throw new Error("Host is offline. Reconnect to refresh usage.");

  const key = usageQueryKey(serverId);
  const cached = queryClient.getQueryData<UsageData>(key);
  // Only stream into an empty or unfinished list. Refreshes keep every card
  // from the last complete read until its replacement is ready.
  const preview = !cached?.snapshots.length || cached.partial;
  let payload;
  for (let attempt = 0; ; attempt++) {
    const { client, generation } = active;
    const onPartial = (part: UsageQuotaListPayload) => {
      if (signal.aborted || !part.snapshots.length) return;
      const current = liveClient();
      if (current?.client !== client || current.generation !== generation) return;
      queryClient.setQueryData(key, usageData(part, generation));
    };
    const options = forceRefresh ? { forceRefresh: true } : undefined;
    const response = await client.usageQuotaList(preview ? { ...options, onPartial } : options).then(
      (value) => ({ value }),
      (error: unknown) => ({ error }),
    );
    if (signal.aborted) throw new Error("Usage request cancelled.");
    const latest = liveClient();
    if (!latest) throw new Error("Host connection lost. Reconnect to refresh usage.");
    if (active.client === latest.client && active.generation === latest.generation) {
      if ("error" in response) throw response.error;
      payload = response.value;
      break;
    }
    // A direct/relay handoff can also deliver a successful, obsolete reply.
    if (attempt > 0) throw new Error("Host connection changed during refresh.");
    active = latest;
  }
  if (payload.error && !payload.snapshots?.length && !Object.keys(payload.errors ?? {}).length) {
    throw new Error(payload.error);
  }
  return usageData(payload, active.generation);
}

export function refreshUsageSchedule(client: QueryClient, serverId: string) {
  void client.refetchQueries(
    { queryKey: ["tasks", serverId, "overview"], type: "active" },
    { cancelRefetch: false },
  );
}

export function useUsage(options: {
  serverId?: string | null;
  enabled?: boolean;
}): UsageResult {
  const cache = useQueryClient();
  const serverId = useMemo(() => {
    const value = options.serverId;
    return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
  }, [options.serverId]);
  const visible = useAppVisible();
  const enabled = (options.enabled ?? true) && visible;
  const client = useHostRuntimeClient(serverId ?? "");
  const isConnected = useHostRuntimeIsConnected(serverId ?? "");
  const queryKey = useMemo(() => usageQueryKey(serverId), [serverId]);
  const forceRefreshRef = useRef(false);

  const online = Boolean(enabled && serverId && client && isConnected);
  const hosts = useMemo(() => serverId && client ? [{ serverId, client }] : [], [serverId, client]);
  useUsageEvents(hosts, online);

  const query = useQuery<UsageData>({
    queryKey,
    enabled: online,
    staleTime: 0,
    refetchOnWindowFocus: false,
    refetchInterval: usageRefreshInterval,
    refetchOnMount: true,
    queryFn: ({ signal, client }) => fetchUsage(serverId, forceRefreshRef.current, signal, client),
  });

  const { data, isLoading, isFetching, refetch, error: queryError } = query;

  const refreshAll = useCallback(
    (refreshOptions?: { forceRefresh?: boolean }) => {
      if (!serverId || !client || !isConnected) {
        return;
      }
      if (refreshOptions?.forceRefresh) {
        forceRefreshRef.current = true;
        refreshUsageSchedule(cache, serverId);
      }
      void refetch().finally(() => {
        forceRefreshRef.current = false;
      });
    },
    [cache, client, isConnected, refetch, serverId],
  );

  const snapshots = data?.snapshots ?? [];
  const errors = data?.errors ?? {};
  const cachedAt = data?.cachedAt ?? null;
  const rpcError = data?.error ?? null;
  const isInitialLoad = isLoading && snapshots.length === 0;
  const isRevalidating = isFetching && !isLoading;

  return {
    snapshots,
    errors,
    cachedAt,
    isLoading,
    isInitialLoad,
    isRevalidating,
    error: rpcError ?? (queryError ? queryError.message : null),
    refreshAll,
  };
}
