import { useLocalSearchParams } from "expo-router";
import { useIsFocused } from "@/hooks/use-is-focused";
import { TmuxPaneBoundary } from "@/components/tmux-pane-boundary";
import { TmuxPaneScreen } from "@/screens/tmux-pane-screen";

export default function TmuxPanePage() {
  const { view } = useLocalSearchParams<{ view?: string }>();
  const focused = useIsFocused();
  if (!focused) return null;
  return <TmuxPaneBoundary><TmuxPaneScreen reader={view === "read"} /></TmuxPaneBoundary>;
}
