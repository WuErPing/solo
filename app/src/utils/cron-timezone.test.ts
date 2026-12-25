import { it, expect } from "vitest";
import { cronToUTC, cronFromUTC } from "./cron-timezone";
it("keeps the local weekday across midnight and fractional offsets", () => {
  expect(cronToUTC("0 1 * * 1", "Asia/Kolkata")).toBe("30 19 * * 0");
  expect(cronFromUTC("30 19 * * 0", "Asia/Kolkata")).toBe("0 1 * * 1");
  expect(cronToUTC("15 * * * *", "Asia/Kolkata")).toBe("45 * * * *");
});
