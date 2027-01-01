import { useQueries } from "@tanstack/react-query";
import { useMemo } from "react";
import { getHostRuntimeStore, isHostRuntimeConnected } from "@/runtime/host-runtime";
import { withLiveTmuxClient } from "@/utils/tmux-rpc";
import { useAppVisible } from "@/hooks/use-app-visible";
import { createHostQueue } from "@/utils/host-queue";
import type { TmuxAgent } from "./use-tmux-agents";

export interface TmuxStatusLineInfo {
  sessionName: string;
  serverId: string;
  statusLeft: string;
  statusCenter: string;
  statusRight: string;
}

export function tmuxStatusLineQueryKey(serverId: string, sessionName: string): readonly string[] {
  return ["tmux-status-line", serverId, sessionName];
}

const readStatus = createHostQueue(4);
const changes = new WeakMap<object, { data: unknown; time: number }>();

function statusInterval(query: { state: { data: unknown } }) {
  const previous = changes.get(query);
  if (!previous || previous.data !== query.state.data) {
    changes.set(query, { data: query.state.data, time: Date.now() });
    return 3000;
  }
  return Date.now() - previous.time < 15000 ? 3000 : 15000;
}

export function useTmuxStatusLines(agents: TmuxAgent[]): TmuxStatusLineInfo[] {
  const visible = useAppVisible();
  const store = getHostRuntimeStore();
  const groups = new Map<string, Set<string>>();
  for (const { serverId, sessionName } of agents) {
    if (!groups.has(serverId)) groups.set(serverId, new Set());
    groups.get(serverId)!.add(sessionName);
  }
  const queries = useQueries({
    queries: Array.from(groups).flatMap(([serverId, names]) => {
      const client = store.getClient(serverId);
      const batch = client?.getLastServerInfoMessage?.()?.capabilities?.tmuxDelta === true;
      const sessions = Array.from(names).sort();
      const size = batch ? 64 : 1;
      return Array.from({ length: Math.ceil(sessions.length / size) }, (_, i) => {
        const chunk = sessions.slice(i * size, (i + 1) * size);
        return {
          queryKey: batch ? ["tmux-status-batch", serverId, chunk] : tmuxStatusLineQueryKey(serverId, chunk[0]),
          enabled: visible && Boolean(client && isHostRuntimeConnected(store.getSnapshot(serverId))),
          staleTime: 3000,
          gcTime: 30000,
          refetchInterval: visible ? statusInterval : false as const,
          queryFn: ({ signal }: { signal: AbortSignal }) => readStatus(signal, () =>
            withLiveTmuxClient(serverId, async (c) => {
              if (batch) {
                const reply = await c.terminal.tmuxStatusLine("", undefined, chunk);
                if (reply.error) throw new Error(reply.error);
                return chunk.map(sessionName => ({
                  serverId, sessionName, statusRight: reply.rightBySession?.[sessionName] ?? "",
                  statusLeft: "", statusCenter: "",
                }));
              }
              const sessionName = chunk[0];
              const { statusLeft, statusCenter, statusRight } = await c.tmuxStatusLine(sessionName);
              return [{ serverId, sessionName, statusLeft, statusCenter, statusRight }];
            })),
        };
      });
    }),
  });

  return useMemo(() => {
    const result: TmuxStatusLineInfo[] = [];
    for (const query of queries) {
      if (query.data) {
        result.push(...query.data);
      }
    }
    return result;
  }, [queries]);
}
