import type { PaneTarget } from "@/stores/tmux-recovery-store";
import { resolveLivePane } from "./use-tmux-pane-input";
import { useState, useCallback } from "react";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { useAppVisible } from "./use-app-visible";
import { useScreenRequest } from "./use-screen-request";

export function useTmuxKillSession(focused: boolean, serverId?: string | null) {
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const visible = useAppVisible();
  const { begin } = useScreenRequest(focused && visible, serverId);
  const killSession = useCallback(async (target: PaneTarget) => {
    const request = begin();
    if (!request) return false;
    let dispatched = false;
    let unsubscribe: (() => void) | undefined;
    setIsLoading(true);
    setError(null);
    try {
      const store = getHostRuntimeStore();
      const client = store.getClient(target.serverId);
      if (client?.getConnectionState().status !== "connected") {
        throw new Error("Reconnect this host before closing a session.");
      }
      let interrupted = false;
      unsubscribe = client.subscribeConnectionStatus((state) => {
        if (state.status !== "connected") interrupted = true;
      });
      await resolveLivePane(client, target);
      if (request.signal.aborted) return false;
      if (interrupted || store.getClient(target.serverId) !== client || client.getConnectionState().status !== "connected") {
        throw new Error("Connection changed. Check the session and try again.");
      }
      dispatched = true;
      const result = await client.tmuxKillSession(target.sessionName);
      if (result.error) {
        setError(result.error);
        return false;
      }
      return true;
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to kill tmux session";
      setError(dispatched ? "Close unconfirmed. Check the refreshed session list. " + message : message);
      return false;
    } finally {
      unsubscribe?.();
      request.finish();
      setIsLoading(false);
    }
  }, [begin]);

  return { killSession, isLoading, error };
}
