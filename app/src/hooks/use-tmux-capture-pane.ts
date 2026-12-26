import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getHostRuntimeStore, isHostRuntimeConnected } from "@/runtime/host-runtime";
import { useAppVisible } from "@/hooks/use-app-visible";
import { withLiveTmuxClient } from "@/utils/tmux-rpc";

const DEFAULT_SCROLLBACK_LINES = 200;
const SCROLLBACK_INCREMENT = 200;
const MAX_SCROLLBACK_LINES = 5000;

// Adaptive polling phases — the next-refetch delay depends on how long
// ago content actually changed (tracked via data identity, see below):
//   active:  changed within last 5s   → 150ms (~7 fps)
//   warm:    changed 5-10s ago        → 1000ms (ramp-down)
//   idle:    stable >10s              → 5000ms (battery saver)
const ACTIVE_POLL_INTERVAL = 150;
const WARM_POLL_INTERVAL = 1000;
const IDLE_POLL_INTERVAL = 5000;
const ACTIVE_PHASE_MS = 5_000;
const WARM_PHASE_MS = 10_000;

export function computeAdaptiveInterval(lastChangedAt: number, now: number): number {
  if (lastChangedAt === 0) return ACTIVE_POLL_INTERVAL;
  const elapsed = now - lastChangedAt;
  if (elapsed <= ACTIVE_PHASE_MS) return ACTIVE_POLL_INTERVAL;
  if (elapsed <= WARM_PHASE_MS) return WARM_POLL_INTERVAL;
  return IDLE_POLL_INTERVAL;
}

// dataUpdatedAt cannot drive the phases: React Query bumps it on every
// successful fetch — even when the payload is unchanged — which pins the
// poller at the active interval forever. Structural sharing (and daemon-side
// content-hash dedup) keep the data reference stable when nothing changed,
// so track the last identity change instead.
const lastDataChangeByQuery = new WeakMap<object, { data: unknown; changedAt: number }>();

export function computeAdaptiveQueryInterval(
  query: { state: { data: unknown } },
  now: number,
): number {
  const data = query.state.data;
  let entry = lastDataChangeByQuery.get(query);
  if (!entry || entry.data !== data) {
    entry = { data, changedAt: now };
    lastDataChangeByQuery.set(query, entry);
  }
  return computeAdaptiveInterval(entry.changedAt, now);
}

export interface TmuxCapturePaneResult {
  content: string;
  isLoading: boolean;
  isLoadingMore: boolean;
  error: string | null;
  refetch: () => void;
  scrollbackLines: number;
  loadMoreHistory: () => void;
  hasMoreHistory: boolean;
  autoRefresh: boolean;
  setAutoRefresh: (value: boolean) => void;
  defaultFg: string | null;
  defaultBg: string | null;
  paneCols: number | null;
  piPaging?: boolean;
}

export function tmuxCapturePaneQueryKey(
  serverId: string,
  paneId: string,
  scrollbackLines: number,
  cols?: number,
): readonly (string | number)[] {
  return ["tmux-capture-pane", serverId, paneId, scrollbackLines, cols ?? "auto"];
}

export function tmuxCapturePanePanePrefix(
  serverId: string,
  paneId: string,
): readonly string[] {
  return ["tmux-capture-pane", serverId, paneId];
}

type Capture = Pick<TmuxCapturePaneResult, "content" | "error" | "defaultFg" | "defaultBg" | "paneCols" | "piPaging"> & {
  contentHash?: string;
};

// A larger cached range may belong to an earlier visit. Keep showing the
// current snapshot until the request succeeds, even on a cache hit.
function resolveRange(query: UseQueryResult<Capture>, fallback?: Capture) {
  const isLoadingMore = Boolean(fallback && query.isFetching);
  return {
    data: fallback && (isLoadingMore || query.error || query.data?.error) ? fallback : query.data,
    captureError: isLoadingMore ? null : query.data?.error,
    isLoading: !fallback && query.isLoading,
    isLoadingMore,
  };
}

export function useTmuxCapturePane(
  serverId: string,
  paneId: string,
  enabled: boolean,
  cols?: number,
  paneIdentity?: string,
  initialScrollback = DEFAULT_SCROLLBACK_LINES,
): TmuxCapturePaneResult {
  const [range, setRange] = useState<{ lines: number; fallback?: Capture }>({ lines: initialScrollback });
  const scrollbackLines = range.lines;
  const [autoRefresh, setAutoRefresh] = useState(true);
  const store = getHostRuntimeStore();
  const client = store.getClient(serverId);
  const snapshot = store.getSnapshot(serverId);
  const isConnected = isHostRuntimeConnected(snapshot);
  const isAppVisible = useAppVisible();

  const identity = JSON.stringify([serverId, paneId, paneIdentity]);
  const [previousIdentity, setPreviousIdentity] = useState(identity);
  if (previousIdentity !== identity) {
    setPreviousIdentity(identity);
    setRange({ lines: initialScrollback });
  }

  // Keep hashes tied to the exact capture range in the query cache. A late
  // reply for a different pane or history depth must never replace this one.
  const query = useQuery<Capture>({
    queryKey: [...tmuxCapturePaneQueryKey(serverId, paneId, scrollbackLines, cols), ...(paneIdentity ? [paneIdentity] : [])],
    enabled: enabled && Boolean(client) && isConnected,
    staleTime: range.fallback ? 0 : 5_000,
    refetchInterval:
      enabled && isAppVisible && autoRefresh
        ? (query) => computeAdaptiveQueryInterval(query, Date.now())
        : false,
    placeholderData: (previous, query) => {
      const key = query?.queryKey;
      return key && key[1] === serverId && key[2] === paneId && key[5] === paneIdentity
        ? previous : undefined;
    },
    retry: 1,
    queryFn: async ({ client: cache, queryKey }) => {
      const previous = cache.getQueryData<Capture>(queryKey);
      const payload = await withLiveTmuxClient(serverId, (c) =>
        c.tmuxCapturePane(paneId, -scrollbackLines, previous?.contentHash, cols),
      );
      if (payload.error && previous) {
        return { ...previous, contentHash: undefined, error: payload.error };
      }
      if (payload.changed === false && !payload.error && previous) {
        return {
          ...previous, error: null, paneCols: payload.paneCols ?? previous.paneCols,
          piPaging: payload.piPaging === true,
        };
      }
      const colors = payload as typeof payload & { defaultFg?: string | null; defaultBg?: string | null };
      return {
        content: payload.content ?? "",
        contentHash: payload.error ? undefined : payload.contentHash ?? undefined,
        error: payload.error ?? null,
        defaultFg: colors.defaultFg ?? null,
        defaultBg: colors.defaultBg ?? null,
        paneCols: payload.paneCols ?? null,
        piPaging: payload.piPaging === true,
      };
    },
  });

  const { error, refetch } = query;
  const { data, captureError, isLoading, isLoadingMore } = resolveRange(query, range.fallback);
  if (range.fallback && !isLoadingMore && !error && !captureError && query.data) {
    setRange({ lines: scrollbackLines });
  }

  // Foreground edge refetch: when the app transitions from hidden to visible
  // while autoRefresh is on, refetch immediately instead of waiting for the
  // next adaptive-poll tick (up to IDLE_POLL_INTERVAL = 5000ms).
  const prevVisibleRef = useRef(isAppVisible);
  useEffect(() => {
    const wasVisible = prevVisibleRef.current;
    prevVisibleRef.current = isAppVisible;
    if (!wasVisible && isAppVisible && enabled && autoRefresh) {
      void refetch();
    }
  }, [isAppVisible, enabled, autoRefresh, refetch]);

  // Push-driven refetch: the daemon broadcasts tmux/pane_changed when it
  // detects pane activity, so we refetch immediately instead of waiting
  // for the next adaptive-poll tick.
  useEffect(() => {
    if (!client || !isConnected || !enabled || !autoRefresh || !isAppVisible) return;
    return client.on?.("tmux/pane_changed", (message) => {
      if (message.payload.paneIds.includes(paneId)) {
        void refetch({ cancelRefetch: false });
      }
    });
  }, [client, isConnected, enabled, isAppVisible, autoRefresh, paneId, refetch]);

  const loadMoreHistory = useCallback(() => {
    if (scrollbackLines >= MAX_SCROLLBACK_LINES) return;
    setRange((prev) => ({
      lines: Math.min(prev.lines + SCROLLBACK_INCREMENT, MAX_SCROLLBACK_LINES),
      fallback: data,
    }));
  }, [scrollbackLines, data]);

  const hasMoreHistory = scrollbackLines < MAX_SCROLLBACK_LINES;

  return useMemo(
    () => ({
      content: data?.content ?? "",
      isLoading,
      isLoadingMore,
      error:
        captureError ??
        (error instanceof Error && error.message !== "Daemon client not available"
          ? error.message
          : null),
      refetch: () => {
        void refetch();
      },
      scrollbackLines,
      loadMoreHistory,
      hasMoreHistory,
      autoRefresh,
      setAutoRefresh,
      defaultFg: data?.defaultFg ?? null,
      defaultBg: data?.defaultBg ?? null,
      paneCols: data?.paneCols ?? null,
      piPaging: data?.piPaging === true,
    }),
    [data, captureError, isLoading, isLoadingMore, error, refetch, scrollbackLines, loadMoreHistory, hasMoreHistory, autoRefresh],
  );
}
