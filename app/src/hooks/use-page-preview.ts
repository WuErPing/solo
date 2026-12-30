import { useId } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAppVisible } from "@/hooks/use-app-visible";
import { useSessionStore } from "@/stores/session-store";

export interface PageTarget {
  serverId: string;
  cwd: string;
  path: string;
  port?: number;
  scripts: boolean;
}
interface Snapshot {
  html: string;
  revision: string;
  warnings?: string[];
}

// The instance key gives each preview its own script policy and revision.
// A hidden tab or stopped preview releases its snapshot. Fullscreen changes
// the presentation only and must not fetch another copy of the document.
export function usePagePreview(target: PageTarget, active: boolean, live: boolean, refresh: number) {
  const { serverId, cwd, path, port, scripts } = target;
  const client = useSessionStore((state) => state.sessions[serverId]?.client);
  const visible = useAppVisible();
  const instance = useId();
  const queryClient = useQueryClient();
  const queryKey = ["htmlPreview", serverId, cwd, path, port, scripts, instance, active, refresh];
  const query = useQuery<Snapshot>({
    queryKey,
    enabled: !!client && active && visible,
    gcTime: 0,
    retry: false,
    refetchInterval: live ? 3500 : false,
    refetchOnWindowFocus: false,
    queryFn: async ({ signal }) => {
      if (!client) throw new Error("Host disconnected.");
      const previous = queryClient.getQueryData<Snapshot>(queryKey);
      const response = await client.workspaces.previewPage(
        { cwd, path, port, scripts, revision: previous?.revision }, undefined, signal,
      );
      const next = response.preview;
      if (response.error || !next) {
        throw new Error(response.error?.includes("unsupported mode") || !response.error
          ? "Update the Solo host to enable HTML previews." : response.error);
      }
      return previous?.revision === next.revision ? previous : next;
    },
  });
  return {
    snapshot: query.data,
    error: client ? query.error?.message : "Host disconnected. Waiting for reconnection…",
  };
}
