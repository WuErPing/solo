import { useIsFocused } from "@/hooks/use-is-focused";
import { TmuxPaneBoundary } from "@/components/tmux-pane-boundary";
import { TmuxPaneScreen } from "@/screens/tmux-pane-screen";

export default function TmuxPanePage() {
  const focused = useIsFocused();
  if (!focused) return null;
  return <TmuxPaneBoundary><TmuxPaneScreen /></TmuxPaneBoundary>;
}
