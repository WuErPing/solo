import { useSyncExternalStore } from "react";
import { AppState } from "react-native";
import { getIsAppActivelyVisible } from "@/utils/app-visibility";
import { isWeb } from "@/constants/platform";

let current = getIsAppActivelyVisible();
const listeners = new Set<() => void>();
let subscription: ReturnType<typeof AppState.addEventListener> | undefined;

function notify(): void {
  const next = getIsAppActivelyVisible();
  if (next === current) return;
  current = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (listeners.size === 1) {
    subscription = AppState.addEventListener("change", notify);
    if (isWeb && typeof document !== "undefined") {
      document.addEventListener("visibilitychange", notify);
      window.addEventListener("focus", notify);
      window.addEventListener("blur", notify);
    }
    // No events were observed between the last unmount and this subscription.
    current = getIsAppActivelyVisible();
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size !== 0) return;
    subscription?.remove();
    subscription = undefined;
    if (isWeb && typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", notify);
      window.removeEventListener("focus", notify);
      window.removeEventListener("blur", notify);
    }
  };
}

function getSnapshot(): boolean {
  return listeners.size ? current : getIsAppActivelyVisible();
}

export function useAppVisible(): boolean {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
