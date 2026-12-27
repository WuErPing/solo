import { expect, it } from "vitest";
import { newPlan, planError, orderedIdeas, type Idea } from "./idea-model";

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
