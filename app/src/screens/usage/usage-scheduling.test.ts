import { expect, it } from "vitest";
import { providerSchedule } from "./usage-scheduling";

const provider = { provider: "codex", running: 1, limit: 2, reserved: 4, dailyLimit: 10,
  succeeded: 0, failed: 0, recoveries: 0 };
const scheduler = {
  day: "2026-12-31", mode: "active", waiting: 7, running: 1, limit: 4,
  estimatedMicros: 0, providers: [provider],
};
const task = { source: "idea", id: "a", title: "Run", cwd: "/app", provider: "codex",
  status: "waiting", detail: "Quota resets at 22:00" };

it("reports only the chosen provider's wait, keeping reserved runs separate from measured quota", () => {
  const state = providerSchedule("codex", { scheduler, tasks: [
    task, { ...task, id: "b", provider: "auto" }, { ...task, id: "c", status: "completed" },
  ] });
  expect(state?.summary).toContain("1/2 busy");
  expect(state?.summary).toContain("1 waiting");
  expect(state?.detail).toBe(task.detail);
  expect(providerSchedule("kimi", { scheduler, tasks: [] })).toBeUndefined();
  expect(providerSchedule("codex", undefined)).toBeUndefined();
});

it("shows host pauses, daily limits and cooldowns without inferring a wait from low quota", () => {
  const get = (mode: string, patch = {}) => providerSchedule("codex", {
    scheduler: { ...scheduler, mode, providers: [{ ...provider, ...patch }] }, tasks: [],
  });
  expect(get("draining")?.detail).toContain("draining");
  expect(get("active", { reserved: 10 })?.detail).toContain("Daily");
  expect(get("active", { failureCode: "QUOTA_EXHAUSTED", retryAt: "2026-12-31T08:00:00Z" })?.detail)
    .toContain("QUOTA_EXHAUSTED");
  expect(get("active")?.detail).toBeFalsy();
});
