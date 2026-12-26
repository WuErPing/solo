import { useLocalSearchParams } from "expo-router";
import { IdeasScreen } from "@/screens/ideas/ideas-screen";

export default function IdeasPage() {
  const params = useLocalSearchParams<{ serverId?: string; tab?: string }>();
  return <IdeasScreen initialHost={params.serverId} initialTasks={params.tab === "tasks"} />;
}
