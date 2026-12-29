import type { Idea, IdeaPlan, IdeaRun } from "@server/server/schedule/ideas-schemas";
export type { Idea, IdeaPlan, IdeasAction } from "@server/server/schedule/ideas-schemas";

function firstIdeaLine(prompt: string) {
  return prompt.trimStart().split(/[\r\n\u2028\u2029]/, 1)[0].trimEnd();
}

// Task summaries and older hosts need a title. Only shorten the label, never the agent's input.
export function ideaTitle(prompt: string) {
  const line = firstIdeaLine(prompt);
  const chars = Array.from(line);
  return chars.length > 120 ? chars.slice(0, 119).join("").trimEnd() + "…" : line;
}

// Older ideas and offline drafts can have a separate, user-written name.
export function customIdeaTitle(item?: Pick<Idea, "title" | "prompt">) {
  if (!item) return "";
  const title = item.title.trim();
  return title && title !== ideaTitle(item.prompt) ? title : "";
}

// A line break can give the preview a heading. Never split a paragraph at the task label limit.
export function ideaPreview({ title, prompt }: Pick<Idea, "title" | "prompt">) {
  const body = prompt.trim();
  const lead = firstIdeaLine(body);
  if (body === lead || title.trim() !== lead) return { lead: "", body };
  // Skip blank lines between sections, keeping indentation on the next line.
  return { lead, body: body.slice(lead.length).replace(/^\s*[\r\n\u2028\u2029]/, "") };
}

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

// Reuse the project and model, never inherit unattended permissions or deadlines.
export function oneTimePlan(settings?: IdeaPlan): IdeaPlan {
  const defaults = newPlan(settings?.zone);
  const { cwd, provider, reserve, model, modeId, thinking } = settings ?? defaults;
  return {
    ...defaults,
    repeat: "now",
    agentSession: true,
    cwd,
    provider,
    reserve,
    model,
    thinking,
    modeId: settings?.agentSession || modeId === "plan" ? modeId : undefined,
    timeoutMinutes: settings?.agentSession ? settings.timeoutMinutes : undefined,
  };
}

export function planError(plan: IdeaPlan): string | null {
  if (!plan.cwd.trim()) return "Choose a project or enter its path on this host.";
  if (
    plan.attempts !== undefined &&
    (!Number.isInteger(plan.attempts) ||
      plan.attempts < 1 ||
      plan.attempts > 10 ||
      !(plan.check?.trim() || plan.verifyPrompt?.trim()))
  )
    return "Enter a verification command or review criteria and choose 1–10 attempts.";
  if (plan.repeat === "now") return null;
  if (plan.repeat === "cron")
    return plan.cron?.trim().split(/\s+/).length === 5 ? null : "Enter a five-field cron expression.";
  if (plan.repeat === "interval") {
    const n = plan.intervalMinutes ?? 0;
    return Number.isInteger(n) && n >= 1 && n <= 525600
      ? null
      : "Use a whole number of minutes from 1 to 525600.";
  }
  return windowError(plan);
}
function windowError(plan: IdeaPlan) {
  const day = new Date(plan.date + "T00:00:00Z");
  if (Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== plan.date)
    return "Use a valid date in YYYY-MM-DD format.";
  if (![plan.start, plan.end].every((value) => /^([01]\d|2[0-3]):[0-5]\d$/.test(value)))
    return "Use 24-hour times in HH:mm format.";
  if (plan.start === plan.end) return "Choose a different end time.";
  return null;
}

export const providerName = (id: string) =>
  ({ auto: "Auto", kimi: "Kimi", codex: "Codex", claude: "Claude", pi: "Pi", opencode: "OpenCode" })[id] ??
  id;
export const repeatName = (id: string) =>
  ({
    now: "Now",
    cron: "Cron",
    interval: "Interval",
    once: "Once",
    daily: "Daily",
    weekdays: "Weekdays",
    weekly: "Weekly",
  })[id] ?? id;
export const metered = (provider: string) => ["auto", "codex", "kimi"].includes(provider);
export function planLabel(p: IdeaPlan) {
  const timing =
    p.repeat === "interval"
      ? "Every " + p.intervalMinutes + " min"
      : p.repeat === "cron"
        ? "Cron · " + p.cron + " · " + p.zone
        : p.repeat === "now"
          ? (p.agentSession ? "Agent session" : "One-time task")
          : repeatName(p.repeat) + " · " + p.start + "–" + p.end;
  return [
    timing,
    providerName(p.provider) + (metered(p.provider) ? " > " + p.reserve + "%" : ""),
    p.attempts ? "Verify · up to " + p.attempts + " attempts" : "",
    p.catchUp ? "Catch up once" : "",
    p.keepRunning ? "Keep running across restarts" : "",
  ]
    .filter(Boolean)
    .join(" · ");
}
export function scheduled(idea: Idea) {
  return ["running", "queued", "waiting", "paused"].includes(idea.task?.status ?? "");
}
export function filterIdeas(items: Idea[], search: string) {
  const q = search.toLowerCase().trim();
  if (!q) return items;
  return items.filter((item) => item.title.toLowerCase().includes(q) || item.prompt.toLowerCase().includes(q));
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

function runDescription(run: IdeaRun) {
  return run.description?.trim() || run.instructions?.trim() || "";
}

// Older hosts didn't snapshot the task. Never substitute the current prompt
// or project, which may have changed between runs.
export function describeRun(run: IdeaRun) {
  const duration = elapsed(run);
  const description = runDescription(run);
  const saved = run.summary?.trim();
  if (run.status === "stopped")
    return { status: "Stopped", summary: saved || "Stopped by user", problem: true, duration, description };
  const last = run.attempts?.at(-1);
  if (run.status === "running") {
    return {
      status: "Running",
      summary: last ? "Attempt " + run.attempts?.length + " · " + last.status : "Work in progress",
      problem: false,
      duration,
      description,
    };
  }
  if (run.status === "failed" || run.status === "interrupted" || run.error?.trim()) {
    const interrupted = run.status === "interrupted";
    const fallback = interrupted
      ? "Run interrupted. Check the project before retrying."
      : "The agent reported a failure.";
    const summary = oldResult(run.error || "") || saved || fallback;
    return { status: interrupted ? "Interrupted" : "Failed", problem: true, summary, duration, description };
  }
  return finishedReport(run, description, duration);
}
function finishedReport(run: IdeaRun, description: string, duration: string) {
  const last = run.attempts?.at(-1);
  const result = run.summary?.trim() || oldResult(run.output || "");
  return {
    status: last?.status === "passed" ? "Verified" : result ? "Completed" : "No result",
    summary: result || "No result was saved. Check the project and CLI login before retrying.",
    problem: !result,
    duration,
    description,
  };
}
