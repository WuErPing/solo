import { formatAt } from "../ideas/idea-model";
import type { Overview } from "../tasks/use-tasks";

export function providerSchedule(provider: string, overview?: Overview) {
  const scheduler = overview?.scheduler;
  if (!scheduler) return;
  const usage = scheduler.providers?.find(p => p.provider === provider);
  // Auto tasks have no provider until the host assigns one. Never guess from a title or quota.
  const waiting = overview.tasks.filter(t => t.provider === provider && t.status === "waiting");
  if (!usage && !waiting.length) return;
  const labels = ["Tasks"];
  if (usage) labels.push(usage.running + "/" + usage.limit + " busy");
  if (waiting.length) labels.push(waiting.length + " waiting");

  const reasons: string[] = [];
  if (scheduler.mode !== "active") reasons.push("Host " + scheduler.mode);
  if (usage?.retryAt && Number.isFinite(Date.parse(usage.retryAt))) {
    reasons.push((usage.failureCode || "Cooldown") + " · Probe after " + formatAt(usage.retryAt));
  }
  if (usage?.dailyLimit && usage.reserved >= usage.dailyLimit) {
    reasons.push("Daily run limit reached");
  }
  if (waiting.length === 1 && waiting[0].detail) reasons.push(waiting[0].detail);
  return { summary: labels.join(" · "), detail: reasons.join(" · ") };
}
