import { useQuery } from "@tanstack/react-query";
import { useCallback, useMemo, useRef } from "react";
import type { UsageQuotaSnapshot } from "@server/client/usage-rpc";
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

// A host can switch between direct and relay clients without changing its
// query key. Resolve the client at request time, including on React Query retries.
export async function fetchUsage(serverId: string | null, forceRefresh: boolean, signal: AbortSignal) {
  const store = getHostRuntimeStore();
  const liveClient = () => {
    const snapshot = serverId ? store.getSnapshot(serverId) : null;
    const client = snapshot?.client;
    return client && isHostRuntimeConnected(snapshot) && client.getConnectionState().status === "connected"
      ? client
      : null;
  };
  const client = liveClient();
  if (!client) {
    throw new Error("Host is offline. Reconnect to refresh usage.");
  }

  const options = forceRefresh ? { forceRefresh: true } : undefined;
  const payload = await client.usageQuotaList(options).catch((error: unknown) => {
    // A newer refresh may already own this query.
    if (signal.aborted) throw error;
    // A read interrupted by a client swap is safe to repeat on its successor.
    const replacement = liveClient();
    if (replacement && replacement !== client) {
      return replacement.usageQuotaList(options);
    }
    if (!replacement) {
      throw new Error("Host connection lost. Reconnect to refresh usage.");
    }
    throw error;
  });
  if (payload.error && !payload.snapshots?.length && !Object.keys(payload.errors ?? {}).length) {
    throw new Error(payload.error);
  }
  return {
    snapshots: payload.snapshots ?? [],
    errors: payload.errors ?? {},
    cachedAt: payload.cachedAt ?? null,
    error: payload.error ?? null,
  };
}

export function useUsage(options: {
  serverId?: string | null;
  enabled?: boolean;
}): UsageResult {
  const serverId = useMemo(() => {
    const value = options.serverId;
    return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
  }, [options.serverId]);
  const enabled = options.enabled ?? true;
  const client = useHostRuntimeClient(serverId ?? "");
  const isConnected = useHostRuntimeIsConnected(serverId ?? "");
  const queryKey = useMemo(() => usageQueryKey(serverId), [serverId]);
  const forceRefreshRef = useRef(false);

  const query = useQuery({
    queryKey,
    enabled: Boolean(enabled && serverId && client && isConnected),
    staleTime: 30_000,
    refetchOnMount: true,
    queryFn: ({ signal }) => fetchUsage(serverId, forceRefreshRef.current, signal),
  });

  const { data, isLoading, isFetching, refetch, error: queryError } = query;

  const refreshAll = useCallback(
    (refreshOptions?: { forceRefresh?: boolean }) => {
      if (!serverId || !client || !isConnected) {
        return;
      }
      if (refreshOptions?.forceRefresh) {
        forceRefreshRef.current = true;
      }
      void refetch().finally(() => {
        forceRefreshRef.current = false;
      });
    },
    [client, isConnected, refetch, serverId],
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
