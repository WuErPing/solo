import { Redirect, useLocalSearchParams } from "expo-router";
import { IdeasScreen } from "@/screens/ideas/ideas-screen";

export default function IdeasPage() {
  const params = useLocalSearchParams<{ serverId?: string; tab?: string }>();
  if (params.tab === "tasks")
    return <Redirect href={{ pathname: "/tasks", params: { serverId: params.serverId } }} />;
  return <IdeasScreen initialHost={params.serverId} />;
}
