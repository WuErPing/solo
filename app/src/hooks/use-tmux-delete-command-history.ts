import { useState, useCallback, useRef } from "react";
import { withLiveTmuxClient } from "@/utils/tmux-rpc";

export function useTmuxDeleteCommandHistory() {
  const pending = useRef(false);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const deleteCommand = useCallback(async (serverId: string, launchCmd: string) => {
    if (pending.current) return false;
    pending.current = true;
    setIsLoading(true);
    setError(null);
    try {
      const result = await withLiveTmuxClient(
        serverId,
        (client) => client.tmuxDeleteCommandHistory(launchCmd),
        { retry: false },
      );
      if (result.error) {
        setError(result.error);
        return false;
      }
      return true;
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to delete command history";
      setError(message);
      return false;
    } finally {
      pending.current = false;
      setIsLoading(false);
    }
  }, []);

  return { deleteCommand, isLoading, error };
}
