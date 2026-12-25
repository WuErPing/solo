import { useLocalSearchParams } from "expo-router";
import { DashboardScreen } from "@/screens/dashboard/dashboard-screen";

export default function HostDashboardPage() {
  const { serverId } = useLocalSearchParams<{ serverId: string }>();
  return <DashboardScreen key={serverId} serverId={serverId} />;
}
