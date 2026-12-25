import { TmuxPaneBoundary } from "@/components/tmux-pane-boundary";
import { TmuxPaneXtermScreen } from "@/screens/tmux-pane-xterm-screen";

export default function TmuxPaneXtermPage() {
  return <TmuxPaneBoundary><TmuxPaneXtermScreen /></TmuxPaneBoundary>;
}
