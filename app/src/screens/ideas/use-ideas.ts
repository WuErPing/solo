import { useAppVisible } from "@/hooks/use-app-visible";
import { useRef } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  getHostRuntimeStore,
  useHostAvailability,
  useHostRuntimeClient,
  useHostRuntimeIsConnected,
} from "@/runtime/host-runtime";
import type { IdeasAction } from "./idea-model";

export function useIdeas(serverId: string, focused: boolean) {
  const visible = useAppVisible();
  const availability = useHostAvailability(serverId);
  const client = useHostRuntimeClient(serverId);
  const connected = useHostRuntimeIsConnected(serverId);
  const caps = client?.getLastServerInfoMessage()?.capabilities;
  const supported = caps?.ideas;
  const enabled = Boolean(connected && client && supported);
  const cache = useQueryClient();
  const queryKey = ["ideas", serverId];
  const busy = useRef(false);
  async function request(action: IdeasAction) {
    if (!enabled || !client) throw new Error("Reconnect this host to continue.");
    const response = await client.schedules.ideas(action);
    if (response.error) throw new Error(response.error);
    return response.ideas;
  }
  const query = useQuery({
    queryKey,
    enabled: enabled && focused && visible,
    staleTime: 0,
    refetchOnMount: "always",
    networkMode: "always",
    queryFn: () => request({ action: "list" }),
    refetchInterval: (queryState) =>
      busy.current ? false : queryState.state.data?.some((i) => i.task?.status === "running") ? 3000 : 20000,
    retry: 1,
  });
  const mutation = useMutation({
    mutationFn: request,
    networkMode: "always",
    retry: false,
    onSuccess: async (data) => {
      await cache.cancelQueries({ queryKey });
      void cache.invalidateQueries({ queryKey: ["tasks", serverId] });
      cache.setQueryData(queryKey, data);
    },
    onError: () => {
      void cache.invalidateQueries({ queryKey });
    },
  });
  async function save(action: IdeasAction) {
    if (busy.current) return false;
    busy.current = true;
    try {
      await mutation.mutateAsync(action);
      return true;
    } catch {
      return false;
    } finally {
      busy.current = false;
    }
  }
  const offline = availability === "offline";
  const issue = connected
    ? supported
      ? query.error?.message
      : "Update Solo on this host to use Ideas."
    : offline
      ? "Host offline. Retrying automatically."
      : undefined;
  return {
    advanced: Boolean(caps?.tasks),
    items: query.data ?? [],
    loading: query.isLoading || (!connected && !offline && !query.data),
    reconnecting: availability === "reconnecting",
    offline,
    issue,
    disabled: !enabled || mutation.isPending,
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
