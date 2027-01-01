import { useEffect, useRef, useState } from "react";

/** Ticking clock for countdown UIs. */
export function useNowMs(intervalMs = 1000, active = true): number {
  const [nowMs, setNowMs] = useState(() => Date.now());

  const paused = useRef(false);
  useEffect(() => {
    if (!active) {
      paused.current = true;
      return;
    }
    if (paused.current) {
      setNowMs(Date.now());
      paused.current = false;
    }
    const timer = setInterval(() => setNowMs(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs, active]);

  return nowMs;
}
