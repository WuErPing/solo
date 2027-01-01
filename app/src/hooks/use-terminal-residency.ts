import { useEffect, useState } from "react";

// Release only the WebView. The pane, its last frame and unsent draft
// remain owned by the screen across background/foreground transitions.
export function useTerminalResidency(visible: boolean) {
  const [released, release] = useState(false);
  if (visible && released) release(false);
  useEffect(() => {
    if (visible) return;
    const timer = setTimeout(() => release(true), 60_000);
    return () => clearTimeout(timer);
  }, [visible]);
  return visible || !released;
}
