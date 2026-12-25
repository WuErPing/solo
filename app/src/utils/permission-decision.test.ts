import { describe, expect, it } from "vitest";
import { checkPermission, isExtendedGrant } from "./permission-decision";

describe("permission recovery", () => {
  it("keeps one-time decisions visible and collapses longer grants", () => {
    expect(isExtendedGrant({ id: "once", label: "Allow once", behavior: "allow" })).toBe(false);
    expect(isExtendedGrant({ id: "always_allow", label: "Allow", behavior: "allow" })).toBe(true);
    expect(
      isExtendedGrant({ id: "persist", label: "Allow for this session", behavior: "allow" }),
    ).toBe(true);
    expect(isExtendedGrant({ id: "deny", label: "Deny", behavior: "deny" })).toBe(false);
  });
  it("never infers a decision from a dropped request or missing host", async () => {
    expect(
      await checkPermission(async () => {
        throw Error("disconnected");
      }, "p"),
    ).toBe("unknown");
    expect(await checkPermission(async () => null, "p")).toBe("unknown");
    expect(
      await checkPermission(async () => ({ agent: { pendingPermissions: [{ id: "p" }] } }), "p"),
    ).toBe("pending");
    expect(
      await checkPermission(
        async () => ({ agent: { pendingPermissions: [{ id: "other" }] } }),
        "p",
      ),
    ).toBe("closed");
  });
});
