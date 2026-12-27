import { beforeEach, describe, expect, it, vi } from "vitest";

const platform = vi.hoisted(() => ({ isWeb: false, getIsElectron: () => false }));
vi.mock("@/constants/platform", () => platform);

const asyncStorageMock = vi.hoisted(() => ({
  getItem: vi.fn<(_: string) => Promise<string | null>>(),
  setItem: vi.fn<(_: string, __: string) => Promise<void>>(),
}));

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: asyncStorageMock,
}));

describe("client-id", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.restoreAllMocks();
    platform.isWeb = false;
    asyncStorageMock.getItem.mockReset();
    asyncStorageMock.setItem.mockReset();
  });

  it("keeps a browser document stable on reconnect without sharing its connection with other tabs", async () => {
    platform.isWeb = true;
    asyncStorageMock.getItem.mockResolvedValue("cid_shared");
    const first = await import("./client-id");
    const id = await first.getOrCreateClientId();
    expect(await first.getOrCreateClientId()).toBe(id);

    // A second browser document shares localStorage but has a separate JS runtime.
    vi.resetModules();
    const second = await import("./client-id");
    expect(await second.getOrCreateClientId()).not.toBe(id);
    expect(asyncStorageMock.getItem).not.toHaveBeenCalled();
    expect(asyncStorageMock.setItem).not.toHaveBeenCalled();
  });

  it("returns stored client id when present", async () => {
    asyncStorageMock.getItem.mockResolvedValue("cid_existing");
    const mod = await import("./client-id");

    const key = await mod.getOrCreateClientId();
    expect(key).toBe("cid_existing");
    expect(asyncStorageMock.getItem).toHaveBeenCalledTimes(1);
    expect(asyncStorageMock.setItem).not.toHaveBeenCalled();
  });

  it("creates and persists a client id when missing", async () => {
    asyncStorageMock.getItem.mockResolvedValue(null);
    asyncStorageMock.setItem.mockResolvedValue();
    vi.spyOn(globalThis.crypto, "randomUUID").mockReturnValue(
      "12345678-1234-1234-1234-1234567890ab",
    );

    const mod = await import("./client-id");
    const key = await mod.getOrCreateClientId();

    expect(key).toBe("cid_123456781234123412341234567890ab");
    expect(asyncStorageMock.setItem).toHaveBeenCalledWith(
      "@solo:client-id-v1",
      "cid_123456781234123412341234567890ab",
    );
  });
});
