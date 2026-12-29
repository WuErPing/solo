import { describe, expect, it } from "vitest";
import { access, filterRows, rowKey, uptime, type Row } from "./instance";

const base: Row = {
  host: "Studio",
  generation: 1,
  serverId: "h1",
  id: "1",
  source: "managed",
  status: "busy",
  provider: "kimi",
  access: "managed",
  agentId: "native-a",
  model: "Test Model",
  cwd: "/work/notes",
  pid: 456,
  nativeId: "ABC99",
};
const rows = [
  base,
  { ...base, host: "Desk", serverId: "h2", provider: "pi", status: "waiting" },
  { ...base, id: "3", provider: "pi", status: "idle" },
];

describe("Agent Center", () => {
  it("scopes reused IDs per host and combines exact filters with free text", () => {
    expect(rowKey(rows[0])).not.toBe(rowKey(rows[1]));
    const filters = { host: "h1", provider: "pi", status: "idle", query: " NOTes " };
    expect(filterRows(rows, filters)).toEqual([rows[2]]);
    expect(filterRows(rows, { ...filters, status: "waiting" })).toEqual([]);
    for (const query of ["studio", "ABC99", "456", "test model", "native-a"]) {
      expect(filterRows(rows, { ...filters, query })).toEqual([rows[2]]);
    }
  });

  it("does not grant actions on incomplete or unknown access", () => {
    expect(access(base)).toBe("managed");
    expect(access({ ...base, agentId: undefined })).toBe("observe");
    expect(access({ ...base, access: "future" })).toBe("observe");
    expect(
      access({ ...base, access: "terminal", source: "tmux", sessionName: "s", paneId: "%3" }),
    ).toBe("observe");
    expect(access({ ...base, access: "resume", id: "" })).toBe("observe");
  });

  it("formats elapsed time without inventing live uptime after exit", () => {
    const startedAt = "2026-10-02T00:00:00Z";
    const now = Date.parse(startedAt) + 27 * 3600000;
    expect(uptime({ ...base, startedAt }, now)).toBe("1d 3h");
    expect(uptime({ ...base, startedAt, status: "exited" }, now)).toBeUndefined();
    expect(uptime({ ...base, startedAt: "invalid" }, now)).toBeUndefined();
    expect(uptime({ ...base, startedAt }, 0)).toBeUndefined();
  });
});
