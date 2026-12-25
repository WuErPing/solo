import { Cron } from "croner";
import type { ScheduleCadence } from "@server/server/schedule/types";

// Mirror NextRunAt in daemon/internal/schedule/cron.go. Never register a timer.
export function nextRuns(
  cadence: ScheduleCadence,
  now: Date,
  maxRuns = 3,
  expiresAt?: string,
): Date[] {
  const count = Math.min(3, Math.max(0, maxRuns));
  if (!count) return [];
  const cutoff = expiresAt ? Date.parse(expiresAt) : Infinity;
  try {
    let runs: Date[];
    if (cadence.type === "every") {
      if (!Number.isSafeInteger(cadence.everyMs) || cadence.everyMs <= 0) return [];
      runs = Array.from(
        { length: count },
        (_, i) => new Date(now.getTime() + cadence.everyMs * (i + 1)),
      );
    } else {
      if (cadence.expression.trim().split(/\s+/).length !== 5) return [];
      runs = new Cron(cadence.expression, { timezone: "UTC" }).nextRuns(count, now);
    }
    return runs.filter((run) => run.getTime() < cutoff);
  } catch {
    // Partially typed cron expressions should not interrupt editing.
    return [];
  }
}

export type FrequencyPreset = "daily" | "hourly" | "weekly" | "custom";
export type CadenceType = "cron" | "every";

export function buildCronFromPreset(preset: FrequencyPreset, hour: number, minute: number): string {
  switch (preset) {
    case "daily":
      return `${minute} ${hour} * * *`;
    case "hourly":
      return `${minute} * * * *`;
    case "weekly":
      return `${minute} ${hour} * * 1`;
    case "custom":
      return "";
  }
}

/** Try to detect which preset matches a local cron expression. */
export function detectPreset(expression: string): {
  preset: FrequencyPreset;
  hour: string;
  minute: string;
} {
  const parts = expression.trim().split(/\s+/);
  if (parts.length !== 5) return { preset: "custom", hour: "9", minute: "0" };
  const [m, h, dom, mon, dow] = parts;

  if (!/^\d+$/.test(m) || (h !== "*" && !/^\d+$/.test(h))) {
    return { preset: "custom", hour: "9", minute: "0" };
  }
  // daily: M H * * *
  if (dom === "*" && mon === "*" && dow === "*") {
    // hourly: M * * * *
    if (h === "*") {
      return { preset: "hourly", hour: "0", minute: m };
    }
    return { preset: "daily", hour: h, minute: m };
  }

  // weekly: M H * * 1 (Monday)
  if (h !== "*" && dom === "*" && mon === "*" && dow === "1") {
    return { preset: "weekly", hour: h, minute: m };
  }

  return { preset: "custom", hour: "9", minute: "0" };
}

export function isValidCron(expression: string) {
  // Keep Croner's extensions out of the five-field Go parser.
  const parts = expression.trim().split(/\s+/);
  if (parts.length !== 5 || /[#@]/.test(expression) || /[a-z]/i.test(parts.slice(0, 3).join("")))
    return false;
  if (/(^|\D)7(\D|$)/.test(parts[4])) return false;
  return nextRuns({ type: "cron", expression }, new Date(), 1).length > 0;
}
