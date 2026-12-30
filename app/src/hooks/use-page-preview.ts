import { useCallback, useEffect, useId, useMemo, useSyncExternalStore } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { PreviewWatch } from "./preview-watch";
import { getRandomBytes } from "expo-crypto";
import { useAppVisible } from "@/hooks/use-app-visible";
import { useSessionStore } from "@/stores/session-store";
import { cssPatch, SnapshotCache, type SnapshotData } from "@/components/preview/reader-policy";
import type { DaemonClient } from "@server/client/daemon-client";

export interface PageTarget {
  serverId: string;
  cwd: string;
  path: string;
  port?: number;
  scripts: boolean;
}

interface Snapshot extends SnapshotData {
  frameId: string;
  watchId?: string;
  sheets?: string[];
}

const cache = new SnapshotCache();

function useConnected(client?: DaemonClient | null) {
  const subscribe = useCallback((notify: () => void) =>
    client?.subscribeConnectionStatus(notify) ?? (() => {}), [client]);
  return useSyncExternalStore(subscribe, () => !!client?.isConnected);
}

function nextSnapshot(cacheKey: string, next: SnapshotData & {watchId?: string}, previous?: Snapshot): Snapshot {
  if (previous && previous.revision === next.revision) return { ...previous, watchId: next.watchId };
  const page = { html: next.html, revision: next.revision, warnings: next.warnings };
  cache.save(cacheKey, page);
  const sheets = previous && cssPatch(previous.html, next.html);
  return { ...page, watchId: next.watchId, sheets: sheets || undefined,
    frameId: sheets && previous ? previous.frameId : next.revision };
}

async function readPreview(client: DaemonClient, target: PageTarget, previous: Snapshot | undefined,
  watch: PreviewWatch | null, invalidate: () => void, signal: AbortSignal) {
  const {cwd,path,port,scripts} = target;
  const watchId = watch ? Array.from(getRandomBytes(12), b => b.toString(16).padStart(2, "0")).join("") : undefined;
  const subscription = watchId ? watch?.start(watchId, invalidate) : undefined;
  try {
    const response = await client.workspaces.previewPage(
      { cwd, path, port, scripts, revision: previous?.revision, watchId }, undefined, signal,
    );
    const next = response.preview;
    if (response.error || !next) {
      throw new Error(response.error?.includes("unsupported mode") || !response.error
        ? "Update the Solo host to enable HTML previews." : response.error);
    }
    if (signal.aborted) throw new Error("Preview closed");
    if (next.watchId === watchId) subscription?.accept();
    else subscription?.abort(false);
    return next;
  } catch (error) {
    subscription?.abort(true);
    throw error;
  }
}

// The instance key isolates subscriptions. Offline fallback is shared only
// by the same host, workspace, path, port and script policy.
export function usePagePreview(target: PageTarget, active: boolean, live: boolean, refresh: number) {
  const { serverId, cwd, path, port, scripts } = target;
  const client = useSessionStore(state => state.sessions[serverId]?.client);
  const connected = useConnected(client);
  const visible = useAppVisible();
  const id = useId();
  const cacheKey = JSON.stringify([serverId, cwd, path, port, scripts]);
  const queryClient = useQueryClient();
  const queryKey = ["htmlPreview", cacheKey, id, active, refresh];
  const enabled = active && connected && visible;
  const subscribe = enabled && live && !port;
  const watch = useMemo(() => subscribe ? new PreviewWatch(client, cwd) : null, [subscribe, client, cwd]);
  useEffect(() => () => watch?.stop(), [watch]);
  const query = useQuery<Snapshot>({
    queryKey, enabled: state => enabled && (live || !state.state.data),
    gcTime: 0, retry: false, refetchOnWindowFocus: false,
    refetchInterval: state => {
      if (!live) return false;
      if (state.state.error) return 10000;
      if (port) return 5000;
      return state.state.data?.watchId ? 16 * 60_000 : 10000;
    },
    queryFn: async ({ signal }) => {
      if (!client) throw new Error("Host disconnected.");
      const previous = queryClient.getQueryData<Snapshot>(queryKey);
      const next = await readPreview(client, target, previous, watch,
        () => void queryClient.invalidateQueries({ queryKey, exact: true }), signal);
      return nextSnapshot(cacheKey, next, previous);
    },
  });
  const { refetch } = query;
  const liveNow = live && enabled;
  useEffect(() => {
    if (!liveNow) return;
    let current = true;
    void refetch({ cancelRefetch: false }).then(result => {
      // A quick pause/resume may reuse a read started by the previous
      // subscription. Renew once after it settles, even on a new connection.
      const id = result.data?.watchId;
      if (current && watch && id && !watch.owns(id)) void refetch();
    });
    return () => { current = false; };
  }, [client, liveNow, watch, refetch]);
  const fallback = active && !query.data && !scripts ? cache.read(cacheKey) : undefined;
  const snapshot: Snapshot | undefined = query.data ?? (fallback && { ...fallback, frameId: fallback.revision });
  return {
    snapshot,
    error: connected ? query.error?.message : "Host disconnected. Waiting for reconnection…",
  };
}
