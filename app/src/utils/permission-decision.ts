import type { AgentPermissionAction } from "@server/server/agent/agent-sdk-types";

export function isExtendedGrant(action: AgentPermissionAction) {
  return (
    action.behavior === "allow" &&
    (action.intent === "implement_resume" ||
      /always|session|remember|persist|future|permanent|project|workspace|all commands|don't ask|do not ask|总是|始终|会话|不再询问/i.test(
        `${action.id} ${action.label}`,
      ))
  );
}

export type PermissionStatus = "pending" | "closed" | "unknown";

export async function checkPermission(
  fetchAgent: () => Promise<{
    agent: { pendingPermissions?: readonly { id: string }[] | null };
  } | null>,
  requestId: string,
): Promise<PermissionStatus> {
  try {
    const result = await fetchAgent();
    const pending = result?.agent.pendingPermissions;
    if (!pending) return "unknown";
    return pending.some((request) => request.id === requestId) ? "pending" : "closed";
  } catch {
    return "unknown";
  }
}
