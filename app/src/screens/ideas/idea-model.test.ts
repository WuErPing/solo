import { expect, it } from "vitest";
import {
  customIdeaTitle,
  describeRun,
  filterIdeas,
  ideaPreview,
  ideaTitle,
  newPlan,
  oneTimePlan,
  planError,
  type Idea,
} from "./idea-model";

it("uses the first nonblank line for task labels and ignores whitespace-only drafts", () => {
  expect(ideaTitle(" \n  \r\n  修复登录  \r\n  保留缩进")).toBe("修复登录");
  expect(ideaTitle("Check CI")).toBe("Check CI");
  expect(ideaTitle(" \n \t ")).toBe("");
});

it("fits the host's 120 character limit without splitting emoji or repeating truncated labels", () => {
  const prefix = "测".repeat(118) + "🚀";
  expect(ideaTitle(prefix + "!")).toBe(prefix + "!");
  const prompt = prefix + "完成";
  const title = ideaTitle(prompt);
  expect(title).toBe(prefix + "…");
  expect(customIdeaTitle({ title, prompt })).toBe("");
});

it("keeps distinct legacy titles and treats a matching first line as part of the instructions", () => {
  const prompt = "  Review parser\n  Check JSON";
  expect(customIdeaTitle({ title: "Legacy name", prompt })).toBe("Legacy name");
  expect(customIdeaTitle({ title: "Review parser", prompt })).toBe("");
});

it("shows a single thought once, even with surrounding blank lines or a shortened task label", () => {
  for (const prompt of ["\n  加上暗色模式 \r\n", "很长的想法".repeat(40)]) {
    expect(ideaPreview({ title: ideaTitle(prompt), prompt })).toEqual({ lead: "", body: prompt.trim() });
  }
});

it("emphasizes a complete first line only when the preview has more content", () => {
  const prompt = "\n  搜索历史  \r\n\r\n  保留最近十条\n  支持清空";
  expect(ideaPreview({ title: ideaTitle(prompt), prompt })).toEqual({
    lead: "搜索历史",
    body: "  保留最近十条\n  支持清空",
  });
  expect(ideaPreview({ title: "Legacy", prompt })).toEqual({ lead: "", body: prompt.trim() });
  const long = "文".repeat(121) + "\n更多细节";
  expect(ideaPreview({ title: ideaTitle(long), prompt: long })).toEqual({ lead: "", body: long });
});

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
it("preserves inbox order when filtering by prompt", () => {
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
  expect(filterIdeas(all, "PARSER")).toEqual(all);
  expect(filterIdeas(all, "LATER").map((i) => i.id)).toEqual(["later"]);
  expect(filterIdeas(all, "")[0].id).toBe("draft");
  const short = { ...record("draft"), title: "Check CI", prompt: "Check CI" };
  expect(filterIdeas([short], "Check CI Check CI")).toEqual([]);
});

it("never reads long prompts when there is no search term", () => {
  const item = {
    id: "1",
    get prompt() {
      throw new Error("read prompt");
    },
  } as unknown as Idea;
  expect(filterIdeas([item], "   ")[0]).toBe(item);
});

const run = {
  startedAt: "2026-12-26T16:00:25Z",
  scheduledAt: "2026-12-26T16:00:00Z",
  finishedAt: "2026-12-26T16:00:30Z",
  provider: "kimi",
  status: "completed",
};

it("uses the saved report and measures elapsed time from the actual start", () => {
  expect(
    describeRun({ ...run, description: "Checked the parser", summary: "12 passed", output: "Verbose log" }),
  ).toMatchObject({ description: "Checked the parser", summary: "12 passed", duration: "5s" });
});

it("handles old, running, interrupted and failed runs without implying success", () => {
  expect(describeRun(run)).toMatchObject({ status: "No result", problem: true });
  expect(describeRun({ ...run, output: "Legacy result" }).summary).toBe("Legacy result");
  expect(describeRun({ ...run, status: "running", finishedAt: undefined }).summary).toMatch(/in progress/i);
  expect(describeRun({ ...run, status: "interrupted" }).summary).toMatch(/interrupted/i);
  expect(describeRun({ ...run, status: "failed", error: "Login failed", output: "progress" }).summary).toBe(
    "Login failed",
  );
  expect(describeRun({ ...run, finishedAt: "invalid" }).duration).toBeFalsy();
});

it("rejects unsafe retries, empty intervals and empty cron expressions", () => {
  const p = { ...newPlan(), cwd: "/tmp", repeat: "now", date: "" };
  expect(planError(p)).toBeNull();
  expect(planError({ ...p, attempts: 3 })).toBeTruthy();
  expect(planError({ ...p, check: "make ci", attempts: 3 })).toBeNull();
  expect(planError({ ...p, repeat: "interval", intervalMinutes: 0 })).toBeTruthy();
  expect(planError({ ...p, repeat: "cron", cron: " " })).toBeTruthy();
});

it("reuses the project and provider for one run without copying a scheduled shell command", () => {
  const plan = oneTimePlan({
    ...newPlan(),
    cwd: "~/code/demo",
    provider: "kimi",
    modeId: "plan",
    attempts: 3,
    check: "make check",
    repeat: "cron",
    cron: "0 1 * * *",
  });
  expect(plan).toMatchObject({ cwd: "~/code/demo", provider: "kimi", modeId: "plan", repeat: "now", agentSession: true });
  expect(plan.attempts).toBeUndefined();
  expect(plan.check).toBeUndefined();
  expect(plan.cron).toBeUndefined();
  expect(planError(plan)).toBeNull();
});

it("starts with Agent defaults instead of importing unattended permissions and time limits", () => {
  const plan = oneTimePlan({ ...newPlan(), provider: "kimi", modeId: "yolo", timeoutMinutes: 5 });
  expect(plan.modeId).toBeUndefined();
  expect(plan.timeoutMinutes).toBeUndefined();
  expect(oneTimePlan({ ...plan, timeoutMinutes: 15 }).timeoutMinutes).toBe(15);
});
