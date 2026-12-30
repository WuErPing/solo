import { useState } from "react";
import { Dimensions } from "react-native";
import { paneKey, useTmuxRecoveryStore, type PaneTarget, type PaneWidth } from "@/stores/tmux-recovery-store";

export function useTmuxWidth(target: PaneTarget | null, paneCols?: number | null) {
  const key = target ? paneKey(target) : "";
  const saved = useTmuxRecoveryStore((s) => s.widths[key]);
  const setWidth = useTmuxRecoveryStore((s) => s.setWidth);
  const [initial] = useState<PaneWidth>(() => {
    const { width, height } = Dimensions.get("window");
    return Math.min(width, height) < 600 ? "wrap" : "fit";
  });
  const mode = saved ?? initial;
  return {
    mode,
    select: (next: PaneWidth) => { if (key && next !== saved) setWidth(key, next); },
    terminal: {
      forceCols: mode === "wrap" ? undefined : paneCols ?? undefined,
      fitToWidth: mode === "fit",
      allowHorizontalScroll: mode === "original",
    },
  };
}
