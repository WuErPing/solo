import { useCallback, useRef, useSyncExternalStore } from "react";
import { getHostRuntimeStore, isHostRuntimeConnected } from "@/runtime/host-runtime";

export function useConnectedHostsSnapshot(
  hosts: { serverId: string; label: string }[],
): { serverId: string; serverLabel: string }[] {
  const lastSnapshot = useRef<{ serverId: string; serverLabel: string }[]>([]);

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
      const connected = hosts
        .filter((host) => isHostRuntimeConnected(store.getSnapshot(host.serverId)))
        .map((host) => ({ serverId: host.serverId, serverLabel: host.label }));

      const previous = lastSnapshot.current;
      if (
        previous.length === connected.length &&
        previous.every(
          (host, index) =>
            host.serverId === connected[index]?.serverId &&
            host.serverLabel === connected[index]?.serverLabel,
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
