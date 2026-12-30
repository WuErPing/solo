import AsyncStorage from "@react-native-async-storage/async-storage";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import type { TmuxAssistModel } from "@server/generated/protocol-schemas";

export interface AssistantPreferences {
  enabled: boolean;
  mode: "direct" | "assist" | "auto";
  // A saved empty string is an explicit opt-out of host model defaults.
  model?: string;
  lines: number;
  maxSteps: number;
  suggestions: boolean;
}

const defaults: AssistantPreferences = {
  enabled: true, mode: "auto", lines: 50, maxSteps: 8, suggestions: true,
};

export function assistantModelId(prefs: AssistantPreferences, models?: TmuxAssistModel[]) {
  return prefs.model ?? models?.find((m) => m.role === "local")?.id ?? "";
}

interface Settings {
  hosts: Record<string, AssistantPreferences>;
  change: (id: string, patch: Partial<AssistantPreferences>) => void;
}

const useAssistantSettings = create<Settings>()(
  persist((set) => ({
    hosts: {},
    change: (id, patch) => set(({ hosts }) => ({
      hosts: { ...hosts, [id]: { ...(hosts[id] ?? defaults), ...patch } },
    })),
  }), {
    name: "tmux-assistant-preferences",
    storage: createJSONStorage(() => AsyncStorage),
  }),
);

export function useAssistantPreferences(serverId: string) {
  const saved = useAssistantSettings((s) => s.hosts[serverId]);
  const change = useAssistantSettings((s) => s.change);
  return { prefs: saved ?? defaults, configured: !!saved, change: (patch: Partial<AssistantPreferences>) => change(serverId, patch) };
}
