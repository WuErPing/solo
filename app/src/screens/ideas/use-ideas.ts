import { useAppVisible } from "@/hooks/use-app-visible";
import { useRef, useSyncExternalStore } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { isNative } from "@/constants/platform";
import { getIdeaLibrary } from "@/stores/local-ideas";
import {
  getHostRuntimeStore,
  useHostAvailability,
  useHostRuntimeClient,
  useHostRuntimeIsConnected,
} from "@/runtime/host-runtime";
import type { IdeasAction } from "./idea-model";
import { requestIdeas } from "./idea-sync";

const noop = () => () => {};
const empty = () => null;

function connectionIssue(connected: boolean, supported: boolean, offline: boolean, local: boolean) {
  if (isNative && !local) return "Local storage unavailable. Offline changes cannot be saved.";
  if (connected && !supported) return "Update Solo on this host to sync Ideas.";
  if (offline && !local) return "Host offline. Retrying automatically.";
}

function useIdeaConnection(serverId: string) {
  const availability = useHostAvailability(serverId);
  const client = useHostRuntimeClient(serverId);
  const connected = useHostRuntimeIsConnected(serverId);
  const caps = client?.getLastServerInfoMessage()?.capabilities;
  const active = connected ? caps : undefined;
  const book = getIdeaLibrary(serverId);
  const state = useSyncExternalStore(book?.subscribe ?? noop, book?.snapshot ?? empty, empty);
  const advanced = Boolean(connected ? caps?.tasks : state?.advanced);
  const enabled = Boolean(connected && client && caps?.ideas);
  const offline = availability === "offline";
  const issue = state?.issue ?? connectionIssue(connected, !!caps?.ideas, offline, !!book);
  return {
    client,
    agentSessions: Boolean(active?.ideaAgentSessions),
    scheduler: Boolean(active?.taskScheduler),

    recovery: Boolean(active?.taskRecovery),
    advanced,
    book,
    connected,
    enabled,
    offline,
    issue,
    reconnecting: availability === "reconnecting",
  };
}

export function useIdeas(serverId: string, focused: boolean) {
  const visible = useAppVisible();
  const connection = useIdeaConnection(serverId);
  const { enabled, book, client, advanced, connected, offline, reconnecting } = connection;
  const cache = useQueryClient();
  const queryKey = ["ideas", serverId];
  const request = requestIdeas(serverId, client);
  const busy = useRef(false);
  const query = useQuery({
    queryKey,
    enabled: enabled && focused && visible,
    staleTime: 0,
    refetchOnMount: "always",
    networkMode: "always",
    queryFn: () => (book ? book.refresh(request, advanced) : request({ action: "list" })),
    refetchInterval: (queryState) =>
      queryState.state.data?.some(
        ({ task }) => task?.status === "running" || (task?.status === "queued" && task.plan.repeat === "now"),
      )
        ? 3000
        : 20000,
    retry: 1,
  });
  const mutation = useMutation({
    mutationFn: async ({ action, draftKey }: { action: IdeasAction; draftKey?: string }) => {
      if (book && ["create", "edit", "delete"].includes(action.action)) {
        book.queue(action, draftKey);
        return;
      }
      if (!enabled) throw new Error("Reconnect this host to continue.");
      if ("id" in action && book?.snapshot().changes.some((c) => c.item.id === action.id))
        throw new Error("Sync this idea before starting or changing its task.");
      const data = await (book ? book.submit(action, request, advanced) : request(action));
      if (draftKey) book?.discard(draftKey);
      return data;
    },
    networkMode: "always",
    retry: false,
    onSuccess: async (data) => {
      if (!data) return;
      await cache.cancelQueries({ queryKey });
      void cache.invalidateQueries({ queryKey: ["tasks", serverId] });
      cache.setQueryData(queryKey, data);
    },
    onError: () => {
      void cache.invalidateQueries({ queryKey });
    },
  });
  async function save(action: IdeasAction, draftKey?: string) {
    if (busy.current) return false;
    busy.current = true;
    try {
      await mutation.mutateAsync({ action, draftKey });
      return true;
    } catch {
      return false;
    } finally {
      busy.current = false;
    }
  }
  const issue = connection.issue ?? query.error?.message;
  const items = book ? book.items() : (query.data ?? []);
  const waiting = !connected && !offline && !book && !query.data;
  return {
    serverId,
    agentSessions: connection.agentSessions,
    scheduler: connection.scheduler,
    control: enabled && Boolean(client?.getLastServerInfoMessage()?.capabilities?.taskControl),
    recovery: connection.recovery,
    book,
    advanced,
    online: enabled,
    items,
    loading: !items.length && (query.isLoading || waiting),
    reconnecting,
    offline,
    issue,
    disabled: (!enabled && !book) || mutation.isPending,
    saving: mutation.isPending,
    refreshing: query.isFetching && !query.isLoading,
    save,
    error: mutation.error?.message,
    reset: () => {
      if (!busy.current) mutation.reset();
    },
    refresh: () =>
      connected ? query.refetch({ cancelRefetch: false }) : getHostRuntimeStore().retryConnection(serverId),
  };
}

export type IdeasState = ReturnType<typeof useIdeas>;
