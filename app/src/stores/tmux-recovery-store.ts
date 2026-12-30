import AsyncStorage from "@react-native-async-storage/async-storage";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { isWeb } from "@/constants/platform";
import type { TmuxPane } from "@/hooks/use-tmux-agents";

export type PaneTarget = Pick<TmuxPane, "serverId" | "sessionName" | "paneId" | "panePid">;

export function paneKey(target: PaneTarget): string {
  return JSON.stringify([target.serverId, target.sessionName, target.paneId, target.panePid]);
}

export function paneTarget({ serverId, sessionName, paneId, panePid }: PaneTarget): PaneTarget {
  return { serverId, sessionName, paneId, panePid };
}

export interface PaneDraft {
  text: string;
  status: "idle" | "sending" | "sent" | "failed" | "unknown";
  error?: string;
  revision?: number;
  scroll?: { offset: number; lines: number; fromEnd?: boolean } | null;
}

export const paneWidths = ["wrap", "original", "fit"] as const;
export type PaneWidth = typeof paneWidths[number];

function recentWidths(widths: Record<string, PaneWidth>) {
  return Object.fromEntries(Object.entries(widths).filter(([, mode]) => paneWidths.includes(mode)).slice(-20));
}

interface RecoveryState {
  widths: Record<string, PaneWidth>;
  setWidth: (key: string, mode: PaneWidth) => void;
  target: PaneTarget | null;
  drafts: Record<string, PaneDraft>;
  select: (target: PaneTarget | null) => void;
  update: (key: string, patch: Partial<PaneDraft>) => void;
}

export const emptyDraft: PaneDraft = { text: "", status: "idle" };

// A tab can have a different target than its neighbours. Denied browser storage
// and unavailable device storage must still allow in-memory editing.
const storage = {
  getItem: async (key: string) => {
    try {
      return isWeb ? sessionStorage.getItem(key) : await AsyncStorage.getItem(key);
    } catch {
      return null;
    }
  },
  setItem: async (key: string, value: string) => {
    try {
      if (isWeb) sessionStorage.setItem(key, value);
      else await AsyncStorage.setItem(key, value);
    } catch { /* keep the in-memory draft */ }
  },
  removeItem: async (key: string) => {
    try {
      if (isWeb) sessionStorage.removeItem(key);
      else await AsyncStorage.removeItem(key);
    } catch { /* storage unavailable */ }
  },
};

export const useTmuxRecoveryStore = create<RecoveryState>()(
  persist(
    (set) => ({
      target: null,
      widths: {},
      setWidth: (key, mode) => set(({ widths }) => {
        const next = { ...widths };
        delete next[key];
        next[key] = mode;
        return { widths: recentWidths(next) };
      }),
      drafts: {},
      select: (target) => set({ target: target && paneTarget(target) }),
      update: (key, patch) => set(({ drafts }) => {
        const draft = { ...(drafts[key] ?? emptyDraft), ...patch };
        if (patch.text !== undefined) draft.revision = (draft.revision ?? 0) + 1;
        const next = { ...drafts };
        delete next[key];
        if (draft.text || draft.scroll || draft.status !== "idle") next[key] = draft;
        return { drafts: next };
      }),
    }),
    {
      name: "tmux-pane-recovery-v1",
      storage: createJSONStorage(() => storage),
      // Don't retain terminal output, raw keystrokes, error details, or sent
      // commands. A lost in-flight receipt must require manual review on resume.
      partialize: ({ target, drafts, widths }) => ({
        target, widths,
        drafts: Object.fromEntries(Object.entries(drafts)
          .filter(([, draft]) => draft.text || draft.scroll || ["sending", "unknown"].includes(draft.status))
          .slice(-20)
          .map(([key, draft]) => [key, {
            text: draft.text,
            scroll: draft.scroll,
            status: ["sending", "unknown"].includes(draft.status) ? "unknown" : "idle",
          }])),
      }),
      merge: (saved, current) => {
        const { target, drafts, widths } = (saved ?? {}) as Partial<RecoveryState>;
        const valid = target && typeof target.serverId === "string" &&
          typeof target.sessionName === "string" && typeof target.paneId === "string" &&
          Number.isInteger(target.panePid);
        return {
          ...current,
          target: current.target ?? (valid ? paneTarget(target) : null),
          widths: recentWidths({ ...widths, ...current.widths }),
          drafts: {
            ...Object.fromEntries(Object.entries(drafts ?? {}).filter(([, draft]) =>
              typeof draft?.text === "string" && ["idle", "unknown"].includes(draft.status))),
            ...current.drafts,
          },
        };
      },
      skipHydration: true,
    },
  ),
);

export const recoveryReady = Promise.resolve(useTmuxRecoveryStore.persist.rehydrate());
