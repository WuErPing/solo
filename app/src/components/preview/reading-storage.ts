import AsyncStorage from "@react-native-async-storage/async-storage";
import { AppState } from "react-native";
import { useEffect, useState } from "react";
import { ReadingHistory, type Reading } from "./reading-state";

const key = "solo.preview.positions.v1";
const readings = new ReadingHistory();
const temporary = new ReadingHistory(8);

export function readPosition(id: string) {
  return (id.startsWith("temporary:") ? temporary : readings).read(id);
}
let loading: Promise<void> | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;
let writes = Promise.resolve();
let loaded = false;

function flush() {
  if (!timer) return;
  clearTimeout(timer);
  timer = undefined;
  writes = writes.then(() => AsyncStorage.setItem(key, readings.serialize())).catch(() => {});
}

export function saveReading(id: string, position: Reading) {
  if (id.startsWith("temporary:")) return temporary.save(id, position);
  readings.save(id, position);
  timer ??= setTimeout(flush, 850);
}

export function useReadingStorage() {
  const [ready, setReady] = useState(loaded);
  useEffect(() => {
    loading ??= AsyncStorage.getItem(key).then(raw => {
      if (raw) readings.restore(raw);
    }).catch(() => {}).then(() => { loaded = true; });
    let alive = true;
    void loading.then(() => { if (alive) setReady(true); });
    const subscription = AppState.addEventListener("change", state => {
      if (state !== "active") flush();
    });
    return () => { alive = false; subscription.remove(); flush(); };
  }, []);
  return ready;
}
