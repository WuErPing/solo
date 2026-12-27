import { expect, it } from "vitest";
import { describeRun, newPlan, planError, orderedIdeas, type Idea } from "./idea-model";

it("defaults to tomorrow in the selected time zone across year boundaries", () => {
  const p = newPlan("Asia/Shanghai", new Date("2026-12-30T23:00:00Z"));
  expect(p).toMatchObject({
    date: "2027-01-01",
    start: "00:00",
    end: "08:00",
    provider: "auto",
    repeat: "once",
    reserve: 20,
  });
});
it("allows overnight windows and flags malformed dates or times", () => {
  const p = { ...newPlan(), cwd: "/projects", start: "23:00", end: "08:00" };
  expect(planError(p)).toBeNull();
  for (const bad of [{ end: "23:00" }, { date: "2027-02-29" }, { start: "25:00" }, { cwd: "" }]) {
    expect(planError({ ...p, ...bad })).toBeTruthy();
  }
});
it("prioritizes running then pending tasks, preserves the inbox and filters by prompt", () => {
  const record = (id: string, status?: string, nextAt?: string): Idea => ({
    id,
    version: 1,
    title: id,
    prompt: "Review the parser",
    createdAt: "",
    updatedAt: "",
    runs: [],
    task: status ? { status, plan: newPlan(), nextAt } : undefined,
  });
  const all = [
    record("draft"),
    record("paused", "paused"),
    record("later", "queued", "2027-01-02"),
    record("now", "running"),
    record("early", "queued", "2027-01-01"),
  ];
  expect(orderedIdeas(all, true, "PARSER").map((i) => i.id)).toEqual([
    "now",
    "early",
    "later",
    "paused",
  ]);
  expect(orderedIdeas(all, false, "")[0].id).toBe("draft");
});

it("never reads long prompts when there is no search term", () => {
  const item = { id: "1", get prompt() { throw new Error("read prompt"); } } as unknown as Idea;
  expect(orderedIdeas([item], false, "   ")[0]).toBe(item);
});

const run = {
  startedAt: "2026-12-26T16:00:25Z", scheduledAt: "2026-12-26T16:00:00Z",
  finishedAt: "2026-12-26T16:00:30Z", provider: "kimi", status: "completed",
};

it("uses the saved report and measures elapsed time from the actual start", () => {
  expect(describeRun({ ...run, description: "Checked the parser", summary: "12 passed", output: "Verbose log" }))
    .toMatchObject({ description: "Checked the parser", summary: "12 passed", duration: "5s" });
});

it("handles old, running, interrupted and failed runs without implying success", () => {
  expect(describeRun(run)).toMatchObject({ status: "No result", problem: true });
  expect(describeRun({ ...run, output: "Legacy result" }).summary).toBe("Legacy result");
  expect(describeRun({ ...run, status: "running", finishedAt: undefined }).summary).toMatch(/in progress/i);
  expect(describeRun({ ...run, status: "interrupted" }).summary).toMatch(/interrupted/i);
  expect(describeRun({ ...run, status: "failed", error: "Login failed", output: "progress" }).summary).toBe("Login failed");
  expect(describeRun({ ...run, finishedAt: "invalid" }).duration).toBeFalsy();
});
