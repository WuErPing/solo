import { expect, it } from "vitest";
import { parseUsagePreview } from "./usage-preview";

it("never restores expired quota windows, invalid data or private error text", () => {
  const now = Date.parse("2027-01-01T00:00:00Z");
  const q = { name: "day", label: "Daily", used: 1, usedPct: 10, limit: 10, windowStart: null, resetAt: null };
  const card = { provider: "test", fetchedAt: new Date(now - 1000).toISOString(), plan: null, quotas: [q], error: "private" };
  const expired = { ...card, provider: "old", quotas: [{ ...q, resetAt: new Date(now).toISOString() }] };
  const text = JSON.stringify([card, expired]);
  expect(parseUsagePreview(text, now)).toEqual([{ provider: "test", fetchedAt: card.fetchedAt, plan: null, quotas: [q] }]);
  expect(parseUsagePreview(text, now + 86400000)).toEqual([]);
  expect(parseUsagePreview("bad json", now)).toEqual([]);
});
