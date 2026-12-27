import type { Idea, IdeaPlan, IdeaRun } from "@server/server/schedule/ideas-schemas";
export type { Idea, IdeaPlan, IdeasAction } from "@server/server/schedule/ideas-schemas";

export function newPlan(
  zone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
  now = new Date(),
): IdeaPlan {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    year: "numeric",
    month: "numeric",
    day: "numeric",
  }).formatToParts(now);
  const part = (name: string) => Number(parts.find((p) => p.type === name)?.value);
  const tomorrow = new Date(Date.UTC(part("year"), part("month") - 1, part("day") + 1));
  return {
    zone,
    date: tomorrow.toISOString().slice(0, 10),
    start: "00:00",
    end: "08:00",
    repeat: "once",
    provider: "auto",
    reserve: 20,
    cwd: "",
  };
}

export function planError(plan: IdeaPlan): string | null {
  if (!plan.cwd.trim()) return "Choose a project or enter its path on this host.";
  const day = new Date(plan.date + "T00:00:00Z");
  if (Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== plan.date)
    return "Use a valid date in YYYY-MM-DD format.";
  if (![plan.start, plan.end].every((value) => /^([01]\d|2[0-3]):[0-5]\d$/.test(value)))
    return "Use 24-hour times in HH:mm format.";
  if (plan.start === plan.end) return "Choose a different end time.";
  return null;
}

export const providerName = (id: string) =>
  ({ auto: "Auto", kimi: "Kimi", codex: "Codex" })[id] ?? id;
export const repeatName = (id: string) =>
  ({ once: "Once", daily: "Daily", weekdays: "Weekdays", weekly: "Weekly" })[id] ?? id;
export function scheduled(idea: Idea) {
  return ["running", "queued", "waiting", "paused"].includes(idea.task?.status ?? "");
}
function rank(item: Idea) {
  switch (item.task?.status) {
    case "running":
      return 0;
    case "queued":
    case "waiting":
      return 1;
    case "paused":
      return 2;
    default:
      return 3;
  }
}
export function orderedIdeas(items: Idea[], tasks: boolean, search: string) {
  const q = search.toLowerCase().trim();
  const list = items.filter(
    (item) => (!tasks || item.task) && (!q || (item.title + " " + item.prompt).toLowerCase().includes(q)),
  );
  return tasks
    ? list.sort(
        (a, b) => rank(a) - rank(b) || (a.task?.nextAt ?? "").localeCompare(b.task?.nextAt ?? ""),
      )
    : list;
}
export function formatAt(value: string, zone?: string) {
  return new Date(value).toLocaleString(undefined, {
    timeZone: zone,
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
}

function elapsed(run: IdeaRun): string {
  if (!run.finishedAt) return "";
  const ms = Date.parse(run.finishedAt) - Date.parse(run.startedAt);
  if (!Number.isFinite(ms) || ms < 0) return "";
  if (ms < 1000) return "<1s";
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return seconds + "s";
  const minutes = Math.floor(seconds / 60);
  return minutes + "m" + (seconds % 60 ? " " + (seconds % 60) + "s" : "");
}

function oldResult(text: string) {
  const chars = Array.from(text.trim().replace(/\s+/g, " "));
  return chars.length > 280 ? chars.slice(0, 279).join("") + "…" : chars.join("");
}

// Older hosts didn't snapshot the task. Never substitute the current prompt
// or project, which may have changed between runs.
export function describeRun(run: IdeaRun) {
  const duration = elapsed(run);
  const description = run.description?.trim() || run.instructions?.trim() || "";
  const saved = run.summary?.trim();
  if (run.status === "running") {
    return { status: "Running", summary: "Work in progress", problem: false, duration, description };
  }
  if (run.status === "failed" || run.status === "interrupted" || run.error?.trim()) {
    const interrupted = run.status === "interrupted";
    const fallback = interrupted ? "Run interrupted. Check the project before retrying." : "The agent reported a failure.";
    const summary = oldResult(run.error || "") || saved || fallback;
    return { status: interrupted ? "Interrupted" : "Failed", problem: true, summary, duration, description };
  }
  const result = saved || oldResult(run.output || "");
  return {
    status: result ? "Completed" : "No result",
    summary: result || "No result was saved. Check the project and CLI login before retrying.",
    problem: !result,
    duration,
    description,
  };
}
