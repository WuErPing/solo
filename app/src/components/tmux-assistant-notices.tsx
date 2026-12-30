import { useEffect } from "react";
import { useToast } from "@/contexts/toast-context";
import { useHosts, useHostRuntimeClient } from "@/runtime/host-runtime";
import { useAssistantPreferences } from "@/stores/tmux-assistant";

const notices: Record<string, string> = {
  review: "Ready for review",
  succeeded: "Command or output verified",
  failed: "Assistant stopped · check the pane",
  unknown: "Result unknown · check the pane",
  delivered: "Input delivered",
  answer: "Answer ready",
  clarify: "More details needed",
};

// Only subscribe to existing clients. The notification contains no terminal text.
function HostNotices({ serverId, label }: { serverId: string; label: string }) {
  const client = useHostRuntimeClient(serverId);
  const { prefs } = useAssistantPreferences(serverId);
  const toast = useToast();
  useEffect(() => {
    if (!prefs.enabled || !client) return;
    return client.on("tmux/pane_changed", ({ payload }) => {
      const status = payload.assistantStatus;
      const pane = payload.paneIds[0];
      if (status && pane && notices[status]) toast.show(`${label} · tmux ${pane} · ${notices[status]}`);
    });
  }, [client, prefs.enabled, label, toast]);
  return null;
}

export function TmuxAssistantNotices() {
  const hosts = useHosts();
  return <>{hosts.map(({ serverId, label }) =>
    <HostNotices key={serverId} serverId={serverId} label={label} />)}</>;
}
