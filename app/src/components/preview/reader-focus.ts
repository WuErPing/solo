import { useEffect, useId } from "react";
import { BackHandler, Platform } from "react-native";
import { create } from "zustand";

const useFocusedReader = create<{ owner: string | null }>(() => ({ owner: null }));

export function useReaderFocus() {
  return useFocusedReader(state => state.owner !== null);
}

function release(id: string) {
  if (useFocusedReader.getState().owner === id) useFocusedReader.setState({ owner: null });
}

// Keep the native/Web frame in the same tree. Move surrounding chrome
// instead of reparenting the browser into another native window.
export function useReaderFullscreen(active: boolean) {
  const id = useId();
  const full = useFocusedReader(state => state.owner === id);
  useEffect(() => {
    if (!active || !full) return;
    if (Platform.OS === "web") {
      const escape = (event: KeyboardEvent) => { if (event.key === "Escape") release(id); };
      window.addEventListener("keydown", escape);
      return () => { window.removeEventListener("keydown", escape); release(id); };
    }
    const back = BackHandler.addEventListener("hardwareBackPress", () => { release(id); return true; });
    return () => { back.remove(); release(id); };
  }, [active, full, id]);
  return {
    full,
    toggle: () => full ? release(id) : useFocusedReader.setState({ owner: id }),
  };
}
