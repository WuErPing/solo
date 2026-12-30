import { useLayoutEffect, useRef, useState } from "react";
import { router } from "expo-router";
import { useQueries, useQueryClient } from "@tanstack/react-query";
import type { DaemonClient } from "@server/client/daemon-client";
import { useAppVisible } from "@/hooks/use-app-visible";
import { useConnectedHostsSnapshot } from "@/hooks/use-connected-hosts";
import { useExclusiveAction } from "@/hooks/use-exclusive-action";
import { useIsFocused } from "@/hooks/use-is-focused";
import { providersSnapshotQueryKey } from "@/hooks/use-providers-snapshot";
import { resolveLivePane } from "@/hooks/use-tmux-pane-input";
import { getHostRuntimeStore, isHostRuntimeConnected, useHosts } from "@/runtime/host-runtime";
import { useTmuxAgentStore } from "@/stores/tmux-agent-store";
import { confirmDialog } from "@/utils/confirm-dialog";
import { buildHostAgentDetailRoute } from "@/utils/host-routes";
import { access, paneTarget, rowKey, sameTerminal, type Row } from "./instance";

function connectedClient(serverId: string) {
  const store = getHostRuntimeStore();
  if (!isHostRuntimeConnected(store.getSnapshot(serverId))) return;
  const client = store.getClient(serverId);
  return client?.getLastServerInfoMessage()?.capabilities?.agentCenter ? client : undefined;
}

function generation(id: string) {
  return getHostRuntimeStore().getSnapshot(id)?.clientGeneration ?? -1;
}

const listKey = (id: string) => ["agent-center", id] as const;

export function useAgentCenter() {
  const hosts = useHosts();
  const connected = useConnectedHostsSnapshot(hosts);
  const visible = useAppVisible();
  const active = useIsFocused() && visible;
  const cache = useQueryClient();
  // Both queries and rows must depend on the subscribed connection generation.
  // Reading the store inside hosts.map alone lets React reuse a previous route.
  const sources = hosts.map(({ serverId, label }) => {
    const connection = connected.find((h) => h.serverId === serverId);
    const online = !!connection;
    const supported = online && !!connectedClient(serverId);
    return { serverId, label, online, supported, epoch: connection?.clientGeneration ?? -1 };
  });
  const queries = useQueries({
    queries: sources.map(({ serverId, epoch, supported }) => {
      return {
        queryKey: [...listKey(serverId), epoch],
        enabled: active && supported,
        retry: false,
        refetchInterval: 10000,
        gcTime: 0,
        networkMode: "always" as const,
        queryFn: async () => {
          // A timer can fire between a transport change and the next render.
          const client = connectedClient(serverId);
          if (!client || generation(serverId) !== epoch)
            throw new Error("Reconnect to list agents.");
          const result = await client.agents.center({ action: "list" });
          if (result.error) throw new Error(result.error);
          if (connectedClient(serverId) !== client || generation(serverId) !== epoch)
            throw new Error("Connection changed. Refresh to retry.");
          return { ...result, generation: epoch };
        },
      };
    }),
  });

  const rows: Row[] = [];
  const services = sources.map(({ serverId, label, online, supported, epoch }, index) => {
    const q = queries[index];
    const entries = supported && !q.error && q.data?.generation === epoch ? q.data.entries : [];
    for (const entry of entries) rows.push({ ...entry, serverId, host: label, generation: epoch });
    return {
      serverId,
      label,
      online,
      supported,
      count: entries.length,
      checkedAt: q.dataUpdatedAt,
      loading: supported && q.isLoading,
      warning: supported ? q.error?.message || q.data?.warning : undefined,
    };
  });
  function refresh() {
    void cache.invalidateQueries({ queryKey: ["agent-center"] }, { cancelRefetch: false });
    for (const { serverId } of connected) {
      void cache.invalidateQueries({ queryKey: providersSnapshotQueryKey(serverId) });
    }
  }

  return { active, services, rows, refresh, refreshing: queries.some((q) => q.isFetching) };
}

export type Service = ReturnType<typeof useAgentCenter>["services"][number];

async function openTerminal(client: DaemonClient, row: Row, check: () => void) {
  const target = paneTarget(row);
  if (!target) return;
  const pane = await resolveLivePane(client, target);
  check();
  // A shell can keep the pane PID after the original agent has exited.
  const fresh = await client.agents.center({ action: "terminal", id: row.id });
  check();
  if (fresh.error) throw new Error(fresh.error);
  if (!sameTerminal(row, fresh.entries[0]))
    throw new Error("Agent changed or closed. Refresh and choose the agent again.");
  useTmuxAgentStore
    .getState()
    .setSelectedAgent({ ...pane, serverId: row.serverId, serverLabel: row.host });
  router.push("/tmux-pane-xterm");
}

// Revalidate the connection across every await.
// A late reply must not navigate away from a different screen.
export function useOpenAgent(active: boolean) {
  const current = useRef<object | null>(null);
  useLayoutEffect(() => {
    current.current = active ? {} : null;
    return () => {
      current.current = null;
    };
  }, [active]);
  const cache = useQueryClient();
  const [pending, setPending] = useState("");
  const [error, setError] = useState<{ key: string; message: string }>();
  const open = useExclusiveAction(async (row: Row) => {
    const page = current.current;
    const key = rowKey(row);
    const kind = access(row);
    if (!page || kind === "observe") return;
    setPending(key);
    setError(undefined);
    let requestedResume = false;
    try {
      const { serverId } = row;
      const client = connectedClient(serverId);
      const check = () => {
        if (
          page !== current.current ||
          connectedClient(serverId) !== client ||
          generation(serverId) !== row.generation
        ) {
          throw new Error("Connection changed. Refresh and check the session before continuing.");
        }
      };
      if (!client) throw new Error("Reconnect this host to continue.");
      check();
      if (kind === "terminal") {
        await openTerminal(client, row, check);
        return;
      }
      let id = row.agentId;
      if (kind === "resume") {
        const confirmed = await confirmDialog({
          title: "Resume in Solo?",
          message: [
            "Start a managed session on " +
              row.host +
              "? Some providers load history only after your first message. Earlier messages may be unavailable.",
            row.title || row.provider,
            row.cwd,
            row.nativeId,
          ]
            .filter(Boolean)
            .join("\n"),
          confirmLabel: "Resume",
        });
        if (!confirmed) return;
        check();
        requestedResume = true;
        const reply = await client.agents.center({ action: "resume", id: row.id });
        check();
        if (reply.error) throw new Error(reply.error);
        id = reply.agentId;
      }
      if (!id?.trim())
        throw new Error("No session returned. Refresh and check the host before retrying.");
      router.push(buildHostAgentDetailRoute(serverId, id));
    } catch (err) {
      if (page === current.current) {
        setError({
          key,
          message: err instanceof Error ? err.message : "Could not open this agent.",
        });
      }
    } finally {
      setPending("");
      if (requestedResume) void cache.invalidateQueries({ queryKey: listKey(row.serverId) });
    }
  });
  return { pending, error, open };
}
