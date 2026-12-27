import { HostRouteBootstrapBoundary } from "@/components/host-route-bootstrap-boundary";
import { TasksScreen } from "@/screens/tasks/tasks-screen";

export default function HostTasksRoute() {
  return (
    <HostRouteBootstrapBoundary>
      <TasksScreen />
    </HostRouteBootstrapBoundary>
  );
}
