import { useEffect } from "react";
import { useToast } from "@/contexts/toast-context";
import { useHosts, useHostRuntimeClient } from "@/runtime/host-runtime";
import { useAssistantPreferences } from "@/stores/tmux-assistant";

const notices = new Map<string, [string, string]>([
  ["review", ["Ready for review", "请查看预览"]],
  ["confirm", ["Confirmation required", "请核对并确认"]],
  ["succeeded", ["Command or output verified", "已验证命令或输出"]],
  ["failed", ["Assistant stopped · check the pane", "助手已停止，请检查终端"]],
  ["unknown", ["Result unknown · check the pane", "结果未知，请检查终端"]],
  ["delivered", ["Input delivered", "已送达终端"]],
  ["answer", ["Answer ready", "已收到回答"]],
  ["clarify", ["More details needed", "请补充信息"]],
]);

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
      const message = status && notices.get(status);
      if (!pane || !message) return;
      const zh = Intl.DateTimeFormat().resolvedOptions().locale.startsWith("zh");
      toast.show(zh ? `${message[1]} · ${label} · 窗格 ${pane.replace(/^%/, "")}` : `${label} · tmux ${pane} · ${message[0]}`);
    });
  }, [client, prefs.enabled, label, toast]);
  return null;
}

export function TmuxAssistantNotices() {
  const hosts = useHosts();
  return <>{hosts.map(({ serverId, label }) =>
    <HostNotices key={serverId} serverId={serverId} label={label} />)}</>;
}
