import { useState, useCallback, useRef } from "react";
import { withLiveTmuxClient } from "@/utils/tmux-rpc";

export interface TmuxNewSessionOptions {
  name: string;
  workingDir?: string;
  command?: string;
}

export function useTmuxNewSession() {
  const pending = useRef(false);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const createSession = useCallback(async (serverId: string, options: TmuxNewSessionOptions) => {
    if (pending.current) return null;
    pending.current = true;
    setIsLoading(true);
    setError(null);
    try {
      const result = await withLiveTmuxClient(serverId, (client) =>
        client.tmuxNewSession(options.name, {
          workingDir: options.workingDir,
          command: options.command,
        }),
        { retry: false },
      );
      if (result.error) {
        setError(result.error);
        return null;
      }
      return result.sessionName;
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to create tmux session";
      setError(`Session creation unconfirmed. Check the session list before trying again. ${message}`);
      return null;
    } finally {
      pending.current = false;
      setIsLoading(false);
    }
  }, []);

  return { createSession, isLoading, error };
}
