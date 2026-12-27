import { useIsFocused } from "@/hooks/use-is-focused";
import { TmuxPaneBoundary } from "@/components/tmux-pane-boundary";
import { TmuxPaneXtermScreen } from "@/screens/tmux-pane-xterm-screen";

export default function TmuxPaneXtermPage() {
  const focused = useIsFocused();
  if (!focused) return null;
  return <TmuxPaneBoundary><TmuxPaneXtermScreen /></TmuxPaneBoundary>;
}
