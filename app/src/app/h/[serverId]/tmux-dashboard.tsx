import { useLocalSearchParams } from "expo-router";
import { TmuxDashboardScreen } from "@/screens/tmux-dashboard/tmux-dashboard-screen";

export default function HostTmuxDashboardPage() {
  const { serverId } = useLocalSearchParams<{ serverId: string }>();
  return <TmuxDashboardScreen serverId={serverId} />;
}
