import AsyncStorage from "@react-native-async-storage/async-storage";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

const defaults = ["codex", "kimi", "deepseek", "qoder", "xiaomimimo"];
interface Layout {
  order: string[];
  pinned: string[];
  hidden: string[];
}
const initial: Layout = { order: [], pinned: [], hidden: [] };

function allProviders(ids: string[], order: string[]) {
  return [...new Set([...order, ...defaults, ...ids.slice().sort()])];
}

export function arrangeProviders(ids: string[], layout = initial) {
  const available = new Set(ids);
  const order = allProviders(ids, layout.order).filter((id) => available.has(id));
  const pinned = layout.pinned.filter((id) => available.has(id));
  return {
    visible: [...pinned, ...order.filter((id) => !pinned.includes(id))].filter((id) => !layout.hidden.includes(id)),
    hidden: order.filter((id) => layout.hidden.includes(id)),
    pinned,
  };
}

export type LayoutChange = { pin: string } | { hide: string } | { order: string[] } | "reset";
interface Settings {
  layouts: Record<string, Layout>;
  change: (serverId: string, action: LayoutChange) => void;
}

function toggle(ids: string[], id: string) {
  return ids.includes(id) ? ids.filter((value) => value !== id) : [id, ...ids];
}

// Only replace the visible slots in a group. A missing reading, hidden card,
// or pin keeps its original slot when other providers move around it.
function reorder(slots: string[], moved: string[]) {
  let next = 0;
  return slots.map((id) => moved.includes(id) ? moved[next++] : id);
}

function update(layout: Layout, action: Exclude<LayoutChange, "reset">): Layout {
  if ("pin" in action) return { ...layout, pinned: toggle(layout.pinned, action.pin) };
  if ("hide" in action) return { ...layout, hidden: toggle(layout.hidden, action.hide) };
  const ids = [...new Set(action.order)].filter((id) => !layout.hidden.includes(id));
  return {
    ...layout,
    order: reorder(allProviders(ids, layout.order), ids.filter((id) => !layout.pinned.includes(id))),
    pinned: reorder(layout.pinned, ids.filter((id) => layout.pinned.includes(id))),
  };
}

function uniqueIds(value: unknown): string[] {
  return Array.isArray(value) ? [...new Set(value.filter((id) => typeof id === "string" && id))] : [];
}

export const useUsageLayouts = create<Settings>()(persist((set) => ({
  layouts: {},
  change: (serverId, action) => set((state) => {
    const layouts = { ...state.layouts };
    if (action === "reset") delete layouts[serverId];
    else layouts[serverId] = update(layouts[serverId] ?? initial, action);
    return { layouts };
  }),
}), {
  name: "@solo:usage-layout",
  // Keep editing available if private browsing or device storage denies a write.
  storage: createJSONStorage(() => ({
    getItem: async (key) => {
      try { return await AsyncStorage.getItem(key); } catch { return null; }
    },
    setItem: async (key, value) => {
      try { await AsyncStorage.setItem(key, value); } catch { /* keep in memory */ }
    },
    removeItem: async (key) => {
      try { await AsyncStorage.removeItem(key); } catch { /* keep in memory */ }
    },
  })),
  merge: (saved, current) => {
    const entries = Object.entries((saved as Partial<Settings> | null)?.layouts ?? {});
    const layouts = Object.fromEntries(entries.map(([key, value]) => [key, {
      order: uniqueIds(value?.order), hidden: uniqueIds(value?.hidden), pinned: uniqueIds(value?.pinned),
    }]));
    return { ...current, layouts: { ...layouts, ...current.layouts } };
  },
}));
