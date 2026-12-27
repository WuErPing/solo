import React, { useContext, useEffect, useState } from "react";
import { ActivityIndicator, Text } from "react-native";
import { TmuxPaneVerified } from "@/contexts/tmux-pane-verified";

// Only a slow first capture needs feedback. Checking a pane is silent.
export function TmuxPaneLoading({ color }: { color: string }) {
  return useContext(TmuxPaneVerified) ? <CaptureProgress color={color} /> : null;
}

function CaptureProgress({ color }: { color: string }) {
  const [state, setState] = useState<"waiting" | "loading" | "timeout">("waiting");
  useEffect(() => {
    const loading = setTimeout(() => setState("loading"), 500);
    const timeout = setTimeout(() => setState("timeout"), 8000);
    return () => {
      clearTimeout(loading);
      clearTimeout(timeout);
    };
  }, []);

  if (state === "waiting") return null;
  if (state === "loading") return <ActivityIndicator size="small" color={color} />;
  return (
    <Text style={{ color, fontSize: 14, textAlign: "center", padding: 24 }}>
      Pane content too large or unavailable
    </Text>
  );
}
