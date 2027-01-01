import { loadUsagePreview, saveUsagePreview } from "@/stores/usage-preview";
import { createHostQueue } from "@/utils/host-queue";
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
  saved?: boolean;
  refreshProvider?: (provider: string) => Promise<void>;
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

type UsageData = ReturnType<typeof usageData> & { saved?: boolean };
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

// Restore only into an empty cache. A disk read racing a live response
// (including a provider preview) must never replace newer information.
export function useUsagePreviews(hosts: readonly { serverId: string }[], enabled: boolean) {
  const cache = useQueryClient();
  const ids = JSON.stringify(hosts.map(h => h.serverId));
  useEffect(() => {
    if (!enabled) return;
    let closed = false;
    for (const id of JSON.parse(ids) as string[]) {
      const key = usageQueryKey(id);
      if (cache.getQueryData(key)) continue;
      void loadUsagePreview(id).then(snapshots => {
        if (closed || !snapshots.length || cache.getQueryData(key)) return;
        cache.setQueryData<UsageData>(key, {
          snapshots, errors: {}, generation: -1, partial: true, saved: true,
          cachedAt: snapshots[0].fetchedAt, error: null,
        }, { updatedAt: 0 });
      });
    }
    return () => { closed = true; };
  }, [enabled, cache, ids]);
}

const readHostUsage = createHostQueue(4);

// A provider may finish while a slower full read is still streaming. Track
// revisions by connection so late partial and final replies keep that result.
type UsageOrder = { next: number; full: number; providers: Map<string, number> };
const revisions = new WeakMap<DaemonClient, UsageOrder>();
function usageOrder(client: DaemonClient) {
  let order = revisions.get(client);
  if (!order) {
    order = { next: 0, full: 0, providers: new Map() };
    revisions.set(client, order);
  }
  return order;
}

function mergeProvider(data: UsageData, provider: string, snapshot?: UsageQuotaSnapshot, error?: string): UsageData {
  const snapshots = data.snapshots.filter(s => s.provider !== provider);
  const errors = { ...data.errors };
  const index = data.snapshots.findIndex(s => s.provider === provider);
  if (snapshot) snapshots.splice(index < 0 ? snapshots.length : index, 0, snapshot);
  delete errors[provider];
  if (error) errors[provider] = error;
  return { ...data, snapshots, errors };
}

export function providerRefresh(cache: QueryClient, id: string) {
  const store = getHostRuntimeStore();
  const client = store.getClient(id);
  if (!client?.getLastServerInfoMessage?.()?.capabilities?.usageProviderRefresh) return;
  return async (provider: string) => {
    const key = usageQueryKey(id);
    const before = cache.getQueryData<UsageData>(key);
    const generation = store.getSnapshot(id)?.clientGeneration;
    if (!before || before.saved || before.generation !== generation) return;
    const order = usageOrder(client);
    const request = ++order.next;
    const result = await client.usageQuotaList({ provider, forceRefresh: true });
    if (result.error) throw new Error(result.error);
    const now = store.getSnapshot(id);
    if (now?.client !== client || now?.clientGeneration !== generation) return;
    const updated = result.snapshots?.find(s => s.provider === provider);
    const current = cache.getQueryData<UsageData>(key);
    if (!current || current.generation !== generation || order.full > request ||
        (order.providers.get(provider) ?? 0) > request) return;
    const next = mergeProvider(current, provider, updated, result.errors?.[provider]);
    order.providers.set(provider, request);
    cache.setQueryData(key, next);
    if (!next.partial) void saveUsagePreview(id, next.snapshots);
  };
}

export function useUsageEvents(hosts: readonly { serverId: string }[], enabled: boolean) {
  const queryClient = useQueryClient();
  const previous = useRef(new Map<string, DaemonClient>());
  const pending = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  useEffect(() => {
    const timers = pending.current;
    return () => {
      timers.forEach(timer => clearTimeout(timer));
      timers.clear();
    };
  }, []);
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
          if (pending.current.has(serverId)) return;
          pending.current.set(serverId, setTimeout(() => {
            pending.current.delete(serverId);
            if (getHostRuntimeStore().getClient(serverId) !== client) return;
            void queryClient.cancelQueries({ queryKey });
            void queryClient.invalidateQueries({ queryKey });
          }, 120));
        }));
      }
    }
    for (const [id, timer] of pending.current) {
      if (live.get(id) !== previous.current.get(id)) {
        clearTimeout(timer);
        pending.current.delete(id);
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
): Promise<UsageData> {
  return readHostUsage(signal, () => readQuotas(serverId, forceRefresh, signal, queryClient));
}

function checkUsage(data: UsageData) {
  if (data.error && !data.snapshots.length && !Object.keys(data.errors).length) {
    throw new Error(data.error);
  }
  return data;
}

async function readQuotas(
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
  let data: UsageData;
  for (let attempt = 0; ; attempt++) {
    const { client, generation } = active;
    const order = usageOrder(client);
    const request = ++order.next;
    const reconcile = (payload: UsageQuotaListPayload): UsageData => {
      let result = usageData(payload, generation);
      const current = queryClient.getQueryData<UsageData>(key);
      if (current?.generation === generation) {
        for (const [provider, revision] of order.providers) {
          if (revision <= request) continue;
          result = mergeProvider(result, provider, current.snapshots.find(s => s.provider === provider), current.errors[provider]);
        }
      }
      return result;
    };
    const onPartial = (part: UsageQuotaListPayload) => {
      if (signal.aborted || !part.snapshots.length) return;
      const current = liveClient();
      if (current?.client !== client || current.generation !== generation) return;
      queryClient.setQueryData(key, reconcile(part));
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
      data = checkUsage(reconcile(response.value));
      if (!data.partial && !data.error) order.full = Math.max(order.full, request);
      break;
    }
    // A direct/relay handoff can also deliver a successful, obsolete reply.
    if (attempt > 0) throw new Error("Host connection changed during refresh.");
    active = latest;
  }
  if (serverId && !data.partial && !signal.aborted) void saveUsagePreview(serverId, data.snapshots);
  return data;
}

export function refreshUsageSchedule(client: QueryClient, serverId: string) {
  void client.refetchQueries(
    { queryKey: ["tasks", serverId, "overview"], type: "active" },
    { cancelRefetch: false },
  );
}

function usageCards(data?: UsageData) {
  return {
    saved: data?.saved,
    snapshots: data?.snapshots ?? [],
    errors: data?.errors ?? {},
    cachedAt: data?.cachedAt ?? null,
  };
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
  const hosts = useMemo(() => serverId ? [{ serverId, client }] : [], [serverId, client]);
  useUsageEvents(hosts, online);
  useUsagePreviews(hosts, enabled);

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

  const cards = usageCards(data);
  const rpcError = data?.error ?? null;
  const isRevalidating = isFetching && !isLoading;
  return {
    ...cards,
    refreshProvider: online && serverId && !cards.saved ? providerRefresh(cache, serverId) : undefined,
    isLoading,
    isInitialLoad: isLoading && cards.snapshots.length === 0,
    isRevalidating,
    error: rpcError ?? (queryError ? queryError.message : null),
    refreshAll,
  };
}
