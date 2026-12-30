import { describe, expect, it } from "vitest";
import { buildPageDocument, parsePageEvent, parsePortTarget } from "./page-document";

describe("preview isolation", () => {
  it("permits the observer alone by default and never grants a network or parent origin", () => {
    const page = buildPageDocument('<script>alert("no")</script>', false, "random");
    expect(page.indexOf("Content-Security-Policy")).toBeLessThan(page.indexOf("alert("));
    expect(page).toContain("script-src 'nonce-random'");
    expect(page).toContain("default-src 'none'");
    expect(page).toContain("form-action 'none'");
    expect(buildPageDocument("<p>yes</p>", true, "x")).toContain("script-src 'unsafe-inline' data:");
  });
  it("accepts only current, bounded page events, never privileged commands", () => {
    const valid = { channel: "new", type: "log", text: "hi" };
    expect(parsePageEvent(valid, "new")?.text).toBe("hi");
    expect(parsePageEvent(valid, "old")).toBeNull();
    for (const event of [null, "invalid", { ...valid, type: "open-file" },
      { ...valid, text: "a".repeat(5000) }]) expect(parsePageEvent(event, "new")).toBeNull();
  });
  it("limits development targets to the selected host's local HTTP service", () => {
    expect(parsePortTarget("localhost:5173")).toEqual({ port: 5173, path: "/" });
    expect(parsePortTarget("5173")).toEqual({ port: 5173, path: "/" });
    expect(parsePortTarget("http://localhost:3000/page?a=1")).toEqual({ port: 3000, path: "/page?a=1" });
    for (const input of ["22", "17612", "808080", "http://other:3030", "http://user@localhost:3210", "5173//other"])
      expect(parsePortTarget(input)).toBeNull();
  });
});
