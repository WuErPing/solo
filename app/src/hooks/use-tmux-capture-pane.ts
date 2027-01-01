import type { DaemonClient } from "@server/client/daemon-client";
import type { TmuxCursor } from "@server/generated/protocol-schemas";
import { useQuery, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { PaneRefresh } from "./tmux-refresh";
import { captureTarget, paneSnapshot, type PaneDelta } from "./tmux-frame";
import { TmuxPaneVerified, VerifiedCaptureTarget } from "@/contexts/tmux-pane-verified";
import { getHostRuntimeStore, isHostRuntimeConnected } from "@/runtime/host-runtime";
import { useAppVisible } from "@/hooks/use-app-visible";
import { withLiveTmuxClient } from "@/utils/tmux-rpc";

export const DEFAULT_SCROLLBACK_LINES = 200;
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
  contentHash?: string;
  delta?: PaneDelta;
  isLoading: boolean;
  isLoadingMore: boolean;
  error: string | null;
  refetch: () => void;
  afterInput?: () => void;
  readingHistory?: boolean;
  historyBlocked?: boolean;
  scrollbackLines: number;
  loadMoreHistory: () => void;
  releaseHistory?: () => void;
  setReadingHistory?: (reading: boolean, canPause?: boolean) => void;
  hasMoreHistory: boolean;
  autoRefresh: boolean;
  setAutoRefresh: (value: boolean) => void;
  defaultFg: string | null;
  defaultBg: string | null;
  paneCols: number | null;
  piPaging?: boolean;
  cursor?: TmuxCursor;
  supportsGrid?: boolean;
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

type Capture = Pick<TmuxCapturePaneResult, "content" | "delta" | "error" | "defaultFg" | "defaultBg" | "paneCols" | "piPaging" | "cursor"> & {
  streaming?: boolean;
  contentHash?: string;
};

// A larger cached range may belong to an earlier visit. Keep showing the
// current snapshot until the request succeeds, even on a cache hit.
function resolveRange(query: UseQueryResult<Capture>, fallback: Capture | undefined, verified: boolean) {
  const isLoadingMore = Boolean(fallback && (!verified || query.isFetching));
  return {
    data: fallback && (isLoadingMore || query.error || query.data?.error) ? fallback : query.data,
    captureError: isLoadingMore ? null : query.data?.error,
    rangeReady: Boolean(fallback && !isLoadingMore && !query.error && query.data && !query.data.error),
    isLoading: !fallback && query.isLoading,
    isLoadingMore,
  };
}

function canExpandHistory(data: Capture | undefined, requested: number) {
  if (requested >= MAX_SCROLLBACK_LINES) return false;
  const cursor = data?.cursor;
  if (!data || !cursor) return true;
  if (cursor.historyLines != null) return requested < cursor.historyLines;
  // Older grid hosts send the physical rows, but no explicit history size.
  // A short capture already includes everything they can return.
  return data.content.replace(/\n$/, "").split("\n").length >= cursor.rows + requested;
}

function hasGrid(client: DaemonClient | null | undefined) {
  return client?.getLastServerInfoMessage?.()?.capabilities?.tmuxGrid;
}

type HistoryMode = "live" | "frozen" | "checking";

function useHistoryMode(enabled: boolean, identity: string) {
  const [state, set] = useState<{ reading: boolean; mode: HistoryMode; identity: string }>({
    reading: false, mode: "live", identity,
  });
  if (identity !== state.identity || (!enabled && state.mode !== "live")) {
    set({ reading: false, mode: "live", identity });
  }
  const setReadingHistory = useCallback((reading: boolean, canPause = true) => {
    if (!enabled) return;
    set(prev => {
      if (reading && canPause) return { reading, mode: "frozen", identity };
      const resume = prev.mode === "frozen" || (prev.reading && !reading);
      return { reading, mode: resume ? "checking" : prev.mode, identity };
    });
  }, [enabled, identity]);
  const done = useCallback(() => set(prev => prev.mode === "checking" ? { ...prev, mode: "live" } : prev), []);
  return { ...state, setReadingHistory, done };
}

function useResumeCapture(checking: boolean, refetch: UseQueryResult<Capture>["refetch"], done: () => void, key: readonly (string | number)[]) {
  const cache = useQueryClient();
  useEffect(() => {
    if (!checking) return;
    let closed = false;
    // A desktop prompt can change during reading. Errors also block input
    // through the normal capture error guard until a retry succeeds.
    void (async () => {
      // A pending history page predates this transition. Drain it first.
      if (cache.isFetching({ queryKey: key, exact: true })) await refetch({ cancelRefetch: false });
      if (closed) return;
      const result = await refetch({ cancelRefetch: false });
      if (!closed && (result.isSuccess || result.isError)) done();
    })();
    return () => { closed = true; };
  }, [checking, refetch, done, key, cache]);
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
  const target = useContext(VerifiedCaptureTarget);
  const identity = JSON.stringify([serverId, paneId, paneIdentity]);
  const { reading: readingHistory, mode, setReadingHistory, done } = useHistoryMode(Boolean(target), identity);
  const historyBlocked = mode !== "live";
  const [autoRefresh, setAutoRefresh] = useState(true);
  const store = getHostRuntimeStore();
  const client = store.getClient(serverId);
  const snapshot = store.getSnapshot(serverId);
  const supportsGrid = hasGrid(client);
  const isConnected = isHostRuntimeConnected(snapshot);
  const isAppVisible = useAppVisible();
  const verified = useContext(TmuxPaneVerified);
  const polling = autoRefresh && mode === "live";
  const canRead = enabled && verified && Boolean(client) && isConnected;

  const [previousIdentity, setPreviousIdentity] = useState(identity);
  if (previousIdentity !== identity) {
    setPreviousIdentity(identity);
    setRange({ lines: initialScrollback });
  }

  // Keep hashes tied to the exact capture range in the query cache. A late
  // reply for a different pane or history depth must never replace this one.
  const queryClient = useQueryClient();
  const queryKey = useMemo(() => [
    ...tmuxCapturePaneQueryKey(serverId, paneId, scrollbackLines, cols), ...(paneIdentity ? [paneIdentity] : []),
  ], [serverId, paneId, scrollbackLines, cols, paneIdentity]);
  const [refresh] = useState(() => new PaneRefresh());
  const query = useQuery<Capture>({
    queryKey,
    enabled: canRead,
    gcTime: scrollbackLines > DEFAULT_SCROLLBACK_LINES ? 5_000 : 60_000,
    staleTime: range.fallback ? 0 : autoRefresh ? 5_000 : Infinity,
    refetchOnWindowFocus: false,
    refetchInterval:
      canRead && isAppVisible && polling
        ? (query) => refresh.interval(computeAdaptiveQueryInterval(query, Date.now()), query.state.data?.streaming)
        : false,
    placeholderData: (previous, query) => {
      const key = query?.queryKey;
      return key && key[1] === serverId && key[2] === paneId && key[5] === paneIdentity
        ? previous : undefined;
    },
    retry: 1,
    queryFn: async ({ client: cache, signal }) => {
      const previous = (target && range.fallback) || cache.getQueryData<Capture>(queryKey);
      const started = Date.now();
      const payload = await withLiveTmuxClient(serverId, (c) => {
        if (signal.aborted) throw new Error("Pane capture cancelled");
        if (target && !cols && c.getLastServerInfoMessage?.()?.capabilities?.tmuxDelta) {
          if (c !== client || target.serverId !== serverId || target.paneId !== paneId) throw new Error("Pane changed");
          return captureTarget(c, target, scrollbackLines, previous, signal);
        }
        return c.tmuxCapturePane(paneId, -scrollbackLines, previous?.contentHash, cols);
      });
      if (!signal.aborted && !payload.error) refresh.record(Date.now() - started);
      if (payload.error && previous) {
        return { ...previous, contentHash: undefined, error: payload.error };
      }
      if (payload.changed === false && !payload.error && previous) {
        return {
          ...previous, streaming: payload.streaming, cursor: payload.cursor, error: null, paneCols: payload.paneCols ?? previous.paneCols,
          piPaging: payload.piPaging === true,
        };
      }
      return paneSnapshot(payload);
    },
  });

  const { error, refetch } = query;
  const { data, captureError, isLoading, isLoadingMore, rangeReady } = resolveRange(query, range.fallback, verified);
  if (rangeReady) {
    setRange({ lines: scrollbackLines });
  }

  // Disabling a query stops new polls, but an old in-flight response could
  // still overwrite the last good frame while identity is being checked.
  const readable = useRef(verified);
  useLayoutEffect(() => {
    readable.current = verified;
    if (!verified) void queryClient.cancelQueries({ queryKey, exact: true });
    return () => { readable.current = false; };
  }, [verified, queryClient, queryKey]);

  // The foreground edge can precede verification. Resume immediately once
  // both are ready, sharing any fetch already started by React Query.
  const live = isAppVisible && canRead;
  const wasLive = useRef(live);
  useEffect(() => {
    if (!wasLive.current && live && polling && !target) void refetch({ cancelRefetch: false });
    wasLive.current = live;
  }, [live, polling, refetch, target]);

  const inputRead = useRef<(() => void) | undefined>(undefined);
  useEffect(() => {
    if (!client || !live) return;
    const actions = refresh.subscribe(
      () => refetch({ cancelRefetch: false }),
      () => Boolean(queryClient.isFetching({ queryKey, exact: true })),
    );
    inputRead.current = actions.input;
    const off = polling ? client.on?.("tmux/pane_changed", (message) => {
      if (readable.current && message.payload.paneIds.includes(paneId)) actions.push();
    }) : undefined;
    return () => {
      inputRead.current = undefined;
      actions.dispose();
      off?.();
    };
  }, [client, live, polling, paneId, refetch, refresh, queryClient, queryKey]);

  const shrink = mode === "checking" && !readingHistory && scrollbackLines > DEFAULT_SCROLLBACK_LINES;
  if (shrink) setRange({ lines: DEFAULT_SCROLLBACK_LINES, fallback: data });
  useResumeCapture(mode === "checking" && live && !shrink, refetch, done, queryKey);

  const afterInput = useCallback(() => {
    if (readable.current) inputRead.current?.();
  }, []);

  const releaseHistory = useCallback(() => {
    setRange(prev => prev.lines > DEFAULT_SCROLLBACK_LINES
      ? { lines: DEFAULT_SCROLLBACK_LINES, fallback: data } : prev);
  }, [data]);

  const hasMoreHistory = canExpandHistory(data, scrollbackLines);
  const loadMoreHistory = useCallback(() => {
    if (!verified || !hasMoreHistory) return;
    setRange((prev) => ({
      lines: Math.min(prev.lines + SCROLLBACK_INCREMENT, MAX_SCROLLBACK_LINES),
      fallback: data,
    }));
  }, [verified, hasMoreHistory, data]);

  return useMemo(
    () => ({
      content: data?.content ?? "",
      contentHash: data?.contentHash,
      delta: data?.delta,
      isLoading: isLoading || (!verified && !data),
      isLoadingMore,
      error:
        captureError ??
        (error instanceof Error && error.message !== "Daemon client not available"
          ? error.message
          : null),
      refetch: () => {
        if (readable.current) void refetch();
      },
      scrollbackLines,
      loadMoreHistory, releaseHistory,
      setReadingHistory, readingHistory, historyBlocked, afterInput,
      hasMoreHistory,
      autoRefresh,
      setAutoRefresh,
      defaultFg: data?.defaultFg ?? null,
      defaultBg: data?.defaultBg ?? null,
      paneCols: data?.paneCols ?? null,
      cursor: data?.cursor,
      supportsGrid,
      piPaging: data?.piPaging === true,
    }),
    [data, afterInput, readingHistory, historyBlocked, setReadingHistory, supportsGrid, captureError, isLoading, isLoadingMore, error, verified, refetch, scrollbackLines, loadMoreHistory, releaseHistory, hasMoreHistory, autoRefresh],
  );
}
