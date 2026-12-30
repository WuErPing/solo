import { useLocalSearchParams } from "expo-router";
import { useMemo } from "react";
import { HostRouteBootstrapBoundary } from "@/components/host-route-bootstrap-boundary";
import SettingsScreen from "@/screens/settings-screen";

export default function SettingsHostRoute() {
  const params = useLocalSearchParams<{ serverId?: string; section?: string }>();
  const serverId = typeof params.serverId === "string" ? params.serverId.trim() : "";
  const assistant = params.section === "assistant";
  const view = useMemo(() => ({ kind: "host" as const, serverId, assistant }), [serverId, assistant]);

  return (
    <HostRouteBootstrapBoundary>
      <SettingsScreen view={view} />
    </HostRouteBootstrapBoundary>
  );
}
