import { TmuxPaneBoundary } from "@/components/tmux-pane-boundary";
import { TmuxPaneScreen } from "@/screens/tmux-pane-screen";

export default function TmuxPanePage() {
  return <TmuxPaneBoundary><TmuxPaneScreen /></TmuxPaneBoundary>;
}
