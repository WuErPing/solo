import { expect, it } from "vitest";
import { visibleTasks, countPending, type Task } from "./task-model";

function row(serverId: string, status: string, nextAt = "", lastAt = ""): Task {
  return {
    id: "same",
    source: "idea",
    serverId,
    host: serverId,
    title: "Review",
    provider: "codex",
    cwd: "/tmp",
    status,
    nextAt,
    lastAt,
    lastStatus: lastAt ? "completed" : "",
  };
}
it("keeps identities distinct, sorts active work and includes past runs of recurring jobs", () => {
  const rows = [
    row("A", "paused"),
    row("B", "queued", "2027-02-02", "2027-01-11"),
    row("A", "waiting", "2027-01-03"),
    row("B", "running", "", "2027-01-12"),
    row("A", "completed", "", "2027-01-10"),
  ];
  expect(countPending(rows)).toBe(3);
  expect(visibleTasks(rows, "all", "", "").map((x) => x.status)).toEqual([
    "running",
    "waiting",
    "queued",
    "paused",
    "completed",
  ]);
  expect(visibleTasks(rows, "history", "", "").map((x) => x.serverId)).toEqual(["B", "A"]);
  expect(visibleTasks(rows, "scheduled", "A", "codex").map((x) => x.status)).toEqual(["paused"]);
  expect(visibleTasks(rows, "active", "B", "").map((x) => x.status)).toEqual(["running"]);
});

it("compares run times across host offsets and precision", () => {
  const rows = [
    row("A", "completed", "", "2027-01-02T09:01:00+08:00"),
    row("B", "completed", "", "2027-01-02T01:02:00Z"),
    row("C", "completed", "", "2027-01-02T01:02:00.123Z"),
  ];
  expect(visibleTasks(rows, "history", "", "").map((t) => t.serverId)).toEqual(["C", "B", "A"]);
});

it("constrains a Usage link to the exact host and provider even when names match", () => {
  const rows = [row("A", "waiting"), row("B", "waiting"),
    { ...row("A", "waiting"), provider: "auto", title: "codex" }];
  expect(visibleTasks(rows, "all", "A", "", "codex")).toEqual([rows[0]]);
});
