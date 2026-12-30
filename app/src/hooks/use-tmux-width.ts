import { useState } from "react";
import { Dimensions } from "react-native";

type Width = "wrap" | "original" | "fit";
const next: Record<Width, Width> = { wrap: "original", original: "fit", fit: "wrap" };
const labels = { wrap: "Wrap", original: "1:1", fit: "Fit" };
const chinese = { wrap: "换行", original: "原宽", fit: "缩放" };

export function useTmuxWidth(paneCols?: number | null) {
  // Only choose a default when entering the pane. Keep the user's choice
  // through keyboard, rotation and split-screen layout changes.
  const [mode, setMode] = useState<Width>(() => {
    const { width, height } = Dimensions.get("window");
    return Math.min(width, height) < 600 ? "wrap" : "fit";
  });
  const [names] = useState(() => Intl.DateTimeFormat().resolvedOptions().locale.startsWith("zh") ? chinese : labels);
  return {
    label: names[mode],
    cycle: () => setMode((current) => next[current]),
    terminal: {
      forceCols: mode === "wrap" ? undefined : paneCols ?? undefined,
      fitToWidth: mode === "fit",
      allowHorizontalScroll: mode === "original",
    },
  };
}
