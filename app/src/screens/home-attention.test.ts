import { expect, it } from "vitest";
import { homeAttention, type AttentionAgent } from "./home-attention";
import type { Task } from "./tasks/task-model";

const agent: AttentionAgent = {
  serverId: "one", serverLabel: "Mac", title: "Edit", id: "a/b",
  lastActivityAt: new Date("2026-12-19T00:00:00Z"), status: "idle",
};
const task: Task = {
  id: "same", serverId: "two", host: "PC", title: "Build", source: "schedule", provider: "pi",
  status: "queued", lastStatus: "failed", lastAt: "2026-12-29T00:00:00Z", cwd: "/build",
};

it("ranks approvals ahead of failures and replies, omitting quiet sessions and normal queueing", () => {
  const list = homeAttention([
    agent, { ...agent, id: "b", status: "running" },
    { ...agent, id: "c", requiresAttention: true },
    { ...agent, id: "d", status: "error" },
    { ...agent, pendingPermissionCount: 2, status: "running" },
  ], [task, { ...task, id: "quiet", lastStatus: "succeeded" }]);
  expect(list.map(item => item.reason)).toEqual(["Needs input", "Last run failed", "Failed", "New reply"]);
  expect(list[0].href).toBe("/h/one/agent/a%2Fb");
  expect(list[1].href).toEqual({
    pathname: "/tasks", params: { serverId: "two", source: "schedule", focusId: "same" },
  });
});

it("keeps identical IDs on different hosts and sources separate and suppresses superseded failures", () => {
  const list = homeAttention([], [
    task, { ...task, source: "idea" }, { ...task, serverId: "three" },
    { ...task, id: "retry", status: "running" },
    { ...task, id: "stalled", status: "running", activity: {
      phase: "starting", heartbeatAt: "", progressAt: "", recoveries: 0, warning: "Heartbeat missing",
    } },
  ]);
  expect(new Set(list.map(item => item.key)).size).toBe(4);
  expect(list.map(item => item.reason)).toContain("Heartbeat missing");
});
