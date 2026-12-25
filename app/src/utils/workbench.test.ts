import { describe, expect, it } from "vitest";
import { groupWorkbench, recentWorkspaces, resumeHostRoute, WORKBENCH_ORDER } from "./workbench";

describe("workbench", () => {
  it("keeps requests, failures, unread replies and running agents separate across hosts", () => {
    const base = { serverId: "one", status: "running", lastActivityAt: new Date(1) } as const;
    const pending = { ...base, pendingPermissionCount: 2 };
    const legacy = { ...base, attentionReason: "permission", lastActivityAt: new Date(2) } as const;
    const unread = { ...base, status: "idle", requiresAttention: true } as const;
    const failed = { ...base, status: "error" } as const;
    const other = { ...base, serverId: "two" };
    const agents = [base, unread, pending, other, failed, legacy];
    const groups = groupWorkbench(agents, "one");
    expect(groups.needs_input).toEqual([legacy, pending]);
    expect(groups.running).toEqual([base]);
    expect(groups.attention).toEqual([unread]);
    expect(groups.failed).toEqual([failed]);
    expect(WORKBENCH_ORDER.flatMap((key) => groups[key])).toEqual([
      legacy,
      pending,
      failed,
      base,
      unread,
    ]);
    expect(groupWorkbench(agents, null).running).toEqual([base, other]);
  });

  it("keeps the last open workspace first then uses its most recent activity", () => {
    const projects = ["a", "b", "c"].map((id) => ({ id, workspaceDirectory: "/" + id }));
    const events = [
      { cwd: "/b", lastActivityAt: new Date(2) },
      { cwd: "/b", lastActivityAt: new Date(0) },
      { cwd: "/a", lastActivityAt: new Date(1) },
    ];
    expect(recentWorkspaces(projects, events, "c").map((project) => project.id)).toEqual([
      "c",
      "b",
      "a",
    ]);
    expect(recentWorkspaces(projects, events, "missing")[0].id).toBe("b");
  });

  it("only restores the chosen host", () => {
    expect(resumeHostRoute("one", "/h/one/sessions")).toBe("/h/one/sessions");
    expect(resumeHostRoute("one", "/h/two/sessions")).toBe("/h/one");
    expect(resumeHostRoute("one", null)).toBe("/h/one");
  });
});
