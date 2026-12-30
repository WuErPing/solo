import { useEffect, useState } from "react";
import { View } from "react-native";
import type { TmuxAssistModel } from "@server/generated/protocol-schemas";
import { Options } from "@/components/tmux-assistant";
import { useDaemonConfig } from "@/hooks/use-daemon-config";
import { useHostRuntimeClient } from "@/runtime/host-runtime";
import { settingsStyles } from "@/styles/settings";
import { SettingsSection } from "./settings-section";

export function AssistantSettings({ serverId }: { serverId: string }) {
  const { config } = useDaemonConfig(serverId);
  const client = useHostRuntimeClient(serverId);
  const [models, setModels] = useState<TmuxAssistModel[] | null>();
  const [revision, refresh] = useState(0);
  const available = client?.getLastServerInfoMessage?.()?.capabilities?.tmuxAssistant;
  useEffect(() => {
    if (!available || !client) return;
    let live = true;
    void client.terminal.tmuxAssist({ op: "models", target: { paneId: "", panePid: 0, sessionName: "" } })
      .then((r) => { if (live) setModels(r.error ? null : r.models ?? []); })
      .catch(() => { if (live) setModels(null); });
    return () => { live = false; };
  }, [client, available, config?.llmProviders, revision]);
  if (!available) return null;
  return <SettingsSection title="AI Terminal Assistant">
    <View style={[settingsStyles.card, { padding: 14 }]}>
      <Options serverId={serverId} models={models ?? undefined} loadError={models === null}
        refresh={() => { setModels(undefined); refresh((value) => value + 1); }} />
    </View>
  </SettingsSection>;
}
