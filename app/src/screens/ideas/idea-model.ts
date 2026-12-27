import type { Idea, IdeaPlan } from "@server/server/schedule/ideas-schemas";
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
