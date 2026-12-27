import { useEffect, useSyncExternalStore } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { DaemonClient } from "@server/client/daemon-client";
import { useAppVisible } from "@/hooks/use-app-visible";
import {
  getHostRuntimeStore,
  isHostRuntimeConnected,
  useHostRuntimeClient,
  useHostRuntimeIsConnected,
  useHosts,
} from "@/runtime/host-runtime";
import type { IdeaLibrary } from "@/stores/idea-library";
import { getIdeaLibrary } from "@/stores/local-ideas";
import type { IdeasAction } from "./idea-model";

export function requestIdeas(serverId: string, client: DaemonClient | null) {
  return async (action: IdeasAction) => {
    const store = getHostRuntimeStore();
    const live = () =>
      client && store.getClient(serverId) === client && isHostRuntimeConnected(store.getSnapshot(serverId));
    if (!client || !live()) throw new Error("Reconnect this host to continue.");
    const response = await client.schedules.ideas(action);
    if (!live()) throw new Error("Connection changed. Refresh to check the result.");
    if (response.error) throw new Error(response.error);
    return response.ideas;
  };
}

// A single worker per paired host runs even if the editor or list is closed.
// Scheduling and task controls never enter the durable queue.
export function HostIdeaSync({ serverId, book }: { serverId: string; book: IdeaLibrary }) {
  const cache = useQueryClient();
  const client = useHostRuntimeClient(serverId);
  const connected = useHostRuntimeIsConnected(serverId);
  const visible = useAppVisible();
  const revision = useSyncExternalStore(book.subscribe, book.revision);
  const caps = client?.getLastServerInfoMessage()?.capabilities;
  const supported = caps?.ideas;
  const advanced = Boolean(caps?.tasks);
  useEffect(() => {
    if (!client || !connected || !visible || !supported) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const request = requestIdeas(serverId, client);
    async function sync(delay: number) {
      if (!book.snapshot().changes.some((c) => !c.conflict)) return;
      await book.flush(request, advanced);
      if (stopped) return;
      void cache.invalidateQueries({ queryKey: ["tasks", serverId] });
      if (book.snapshot().changes.some((c) => !c.conflict)) {
        timer = setTimeout(() => void sync(Math.min(delay * 2, 60000)), delay);
      }
    }
    void sync(2000);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [cache, serverId, client, connected, visible, supported, advanced, revision, book]);
  return null;
}

export function IdeaSync() {
  const hosts = useHosts();
  return (
    <>
      {hosts.map(({ serverId }) => {
        const book = getIdeaLibrary(serverId);
        return book && <HostIdeaSync key={serverId} serverId={serverId} book={book} />;
      })}
    </>
  );
}
