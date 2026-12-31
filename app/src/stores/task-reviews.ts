import AsyncStorage from "@react-native-async-storage/async-storage";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

// Only retain opaque run references. A review is personal, never a scheduler verdict.
type Review = { host: string; key: string };
type State = {
  marks: Review[];
  toggle: (host: string, key: string) => void;
  forget: (host: string) => void;
};
const limit = 500;

export const useTaskReviews = create<State>()(persist((set) => ({
  marks: [],
  toggle: (host, key) => set(({ marks }) => {
    const rest = marks.filter(m => m.host !== host || m.key !== key);
    return { marks: rest.length < marks.length ? rest : [{ host, key }, ...marks].slice(0, limit) };
  }),
  forget: host => set(({ marks }) => ({ marks: marks.filter(m => m.host !== host) })),
}), {
  name: "@solo:task-reviews",
  storage: createJSONStorage(() => ({
    getItem: key => AsyncStorage.getItem(key).catch(() => null),
    setItem: (key, value) => AsyncStorage.setItem(key, value).catch(() => undefined),
    removeItem: key => AsyncStorage.removeItem(key).catch(() => undefined),
  })),
  merge: (saved, current) => {
    const rows = (saved as Partial<State> | null)?.marks;
    if (!Array.isArray(rows)) return current;
    const valid = rows.filter(m => typeof m?.host === "string" && typeof m.key === "string");
    return { ...current, marks: [...current.marks, ...valid].slice(0, limit) };
  },
}));
