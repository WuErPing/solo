// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import type { ViewInstance } from "react-native";
import { capturePreview } from "./capture-preview.web";

afterEach(() => vi.unstubAllGlobals());

it("stops sharing and discards a different tab before reading any pixels", async () => {
  const stop = vi.fn();
  const track = {
    getSettings: () => ({ displaySurface: "browser" }),
    getCaptureHandle: () => ({ handle: "unrelated tab" }),
    stop,
  };
  const mediaDevices = {
    setCaptureHandleConfig: vi.fn(),
    getDisplayMedia: async () => ({ getVideoTracks: () => [track], getTracks: () => [track] }),
  };
  vi.stubGlobal("navigator", { mediaDevices });
  await expect(capturePreview({} as ViewInstance)).rejects.toThrow("Wrong tab");
  expect(stop).toHaveBeenCalledOnce();
  expect(mediaDevices.setCaptureHandleConfig).toHaveBeenLastCalledWith({handle:"",permittedOrigins:[]});
});
