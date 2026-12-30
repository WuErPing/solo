import AsyncStorage from "@react-native-async-storage/async-storage";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { arrangeProviders, useUsageLayouts, type LayoutChange } from "./usage-layout";

const disk = vi.hoisted(() => new Map<string, string>());
vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: async (key: string) => disk.get(key) ?? null,
    setItem: async (key: string, value: string) => { disk.set(key, value); },
  },
}));

const providers = ["codex", "kimi", "deepseek", "qoder", "xiaomimimo"];
const read = (ids = providers, host = "a") => arrangeProviders(ids, useUsageLayouts.getState().layouts[host]);
const change = (action: LayoutChange) =>
  useUsageLayouts.getState().change("a", action);

describe("usage provider layout", () => {
  beforeEach(() => useUsageLayouts.setState({ layouts: {} }));

  it("deduplicates readings and errors, then appends new providers in a stable order", () => {
    expect(read(["kimi", "zoe", ...providers.slice().reverse(), "abc"]).visible).toEqual([...providers, "abc", "zoe"]);
  });

  it("moves within each pin group and restores the original position on unpin", () => {
    change({ pin: "qoder" });
    change({ pin: "kimi" });
    expect(read().visible).toEqual(["kimi", "qoder", "codex", "deepseek", "xiaomimimo"]);
    change({ order: ["deepseek", "qoder", "kimi", "codex", "xiaomimimo"] });
    expect(read().visible).toEqual(["qoder", "kimi", "deepseek", "codex", "xiaomimimo"]);
    change({ pin: "kimi" });
    change({ pin: "qoder" });
    expect(read().visible).toEqual(["deepseek", "kimi", "codex", "qoder", "xiaomimimo"]);
  });

  it("retains the slots of temporarily absent and hidden providers when dragging", () => {
    change({ hide: "kimi" });
    change({ order: ["xiaomimimo", "codex", "deepseek"] });
    expect(read().hidden).toEqual(["kimi"]);
    expect(read().visible).toEqual(["xiaomimimo", "codex", "qoder", "deepseek"]);
    change({ hide: "kimi" });
    expect(read().visible).toEqual(["xiaomimimo", "kimi", "codex", "qoder", "deepseek"]);
  });

  it("keeps the list usable when writing device preferences fails", async () => {
    const write = vi.spyOn(AsyncStorage, "setItem").mockRejectedValueOnce(new Error("disk unavailable"));
    change({ hide: "kimi" });
    await Promise.resolve();
    expect(read().visible).not.toContain("kimi");
    write.mockRestore();
  });

  it("remembers only provider preferences per host and resets one host at a time", async () => {
    change({ order: providers.slice().reverse() });
    change({ pin: "kimi" });
    change({ hide: "deepseek" });
    useUsageLayouts.getState().change("b", { hide: "qoder" });
    const saved = new Map(disk);
    useUsageLayouts.setState({ layouts: {} });
    for (const [key, value] of saved) disk.set(key, value);
    await useUsageLayouts.persist.rehydrate();
    expect(read().visible).toEqual(["kimi", "xiaomimimo", "qoder", "codex"]);
    expect(read().hidden).toEqual(["deepseek"]);
    change("reset");
    expect(read().visible).toEqual(providers);
    expect(read(providers, "b").hidden).toEqual(["qoder"]);
  });
});
