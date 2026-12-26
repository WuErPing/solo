import { useRef } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import type { IdeasAction } from "./idea-model";

export function useIdeas(serverId: string, focused: boolean) {
  const client = useHostRuntimeClient(serverId);
  const connected = useHostRuntimeIsConnected(serverId);
  const supported = client?.getLastServerInfoMessage()?.capabilities?.ideas;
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
    enabled: enabled && focused,
    staleTime: 0,
    refetchOnMount: "always",
    networkMode: "always",
    queryFn: () => request({ action: "list" }),
    refetchInterval: () => (busy.current ? false : 20000),
    retry: 1,
  });
  const mutation = useMutation({
    mutationFn: request,
    networkMode: "always",
    retry: false,
    onSuccess: async (data) => {
      await cache.cancelQueries({ queryKey });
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
  const issue = !connected
    ? "Host offline. Reconnect to manage ideas."
    : !supported
      ? "Update Solo on this host to use Ideas."
      : query.error?.message;
  return {
    items: query.data ?? [],
    loading: query.isLoading,
    issue,
    disabled: !enabled || mutation.isPending,
    saving: mutation.isPending,
    save,
    error: mutation.error?.message,
    reset: () => {
      if (!busy.current) mutation.reset();
    },
    refresh: query.refetch,
  };
}
