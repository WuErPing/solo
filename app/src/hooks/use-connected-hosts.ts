import { useCallback, useRef, useSyncExternalStore } from "react";
import { getHostRuntimeStore, isHostRuntimeConnected } from "@/runtime/host-runtime";

type ConnectedHost = { serverId: string; serverLabel: string; clientGeneration: number };

export function useConnectedHostsSnapshot(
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
      for (const { serverId, label } of hosts) {
        const snapshot = store.getSnapshot(serverId);
        if (!snapshot || !isHostRuntimeConnected(snapshot)) continue;
        connected.push({ serverId, serverLabel: label, clientGeneration: snapshot.clientGeneration });
      }

      // A route switch can replace the RPC client without changing online status.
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
