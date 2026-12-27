/**
 * @vitest-environment jsdom
 */
import React from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import PairScanScreen from "./pair-scan";

const scanner = vi.hoisted(() => ({
  source: "settings",
  window: { width: 360, height: 785 },
  layout: { width: 312, height: 620 },
  scan: undefined as undefined | ((result: { data: string }) => Promise<void>),
  connect: vi.fn(),
  save: vi.fn(async () => ({ serverId: "host" })),
}));

vi.mock("@/hooks/use-is-focused", () => ({ useIsFocused: () => true }));
vi.mock("expo-router", () => ({
  useRouter: () => ({ replace: vi.fn() }),
  useLocalSearchParams: () => ({ source: scanner.source }),
}));
vi.mock("expo-camera", () => ({
  useCameraPermissions: () => [{ granted: true, status: "granted" }, vi.fn()],
  CameraView: ({ onBarcodeScanned }: { onBarcodeScanned: typeof scanner.scan }) => {
    scanner.scan = onBarcodeScanned;
    return <div data-testid="camera" />;
  },
}));
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 32, left: 0, right: 0, bottom: 16 }),
}));
vi.mock("react-native-unistyles", async () => {
  const { theme } = await import("@/styles/theme");
  return {
    StyleSheet: { create: (factory: (t: typeof theme) => unknown) => factory(theme) },
    useUnistyles: () => ({ theme }),
  };
});
vi.mock("react-native", () => ({
  useWindowDimensions: () => scanner.window,
  View: ({
    children,
    style,
    testID,
    onLayout,
  }: React.PropsWithChildren<{
    style?: React.CSSProperties;
    testID?: string;
    onLayout?: (event: { nativeEvent: { layout: typeof scanner.layout } }) => void;
  }>) => {
    const layout = scanner.layout;
    React.useLayoutEffect(() => onLayout?.({ nativeEvent: { layout } }), [layout, onLayout]);
    const size = Array.isArray(style) ? Object.assign({}, ...style) : style;
    return (
      <div
        data-testid={testID}
        style={{ width: size?.width, height: size?.height, flexDirection: size?.flexDirection }}
      >
        {children}
      </div>
    );
  },
  Text: ({ children }: React.PropsWithChildren) => <span>{children}</span>,
  Pressable: "button",
  Alert: { alert: vi.fn() },
  Linking: {},
}));
vi.mock("@/constants/platform", () => ({ isWeb: false }));
vi.mock("@/components/headers/back-header", () => ({ BackHeader: () => null }));
vi.mock("@/components/pair-link-modal", () => ({ PairLinkModal: () => null }));
vi.mock("@/components/pair-web-confirm-panel", () => ({ PairWebConfirmPanel: () => null }));
vi.mock("@/runtime/host-runtime", () => ({
  useHostMutations: () => ({ upsertConnectionFromOfferUrl: scanner.save }),
}));
vi.mock("@/utils/test-daemon-connection", () => ({ connectToDaemon: scanner.connect }));

afterEach(() => {
  cleanup();
  scanner.connect.mockReset();
  scanner.save.mockClear();
  scanner.window = { width: 360, height: 785 };
  scanner.layout = { width: 312, height: 620 };
  scanner.source = "settings";
});

describe("Pairing camera", () => {
  it.each(["settings", "onboarding"])(
    "keeps %s instructions outside the camera preview",
    (source) => {
      scanner.source = source;
      render(<PairScanScreen />);
      const preview = screen.getByTestId("camera").parentElement!;
      expect(screen.getByText(/^Scan /)).toBeTruthy();
      expect(preview.textContent).toBe("");
    },
  );

  it("moves the instructions beside the preview in landscape and back below in portrait", () => {
    const { rerender } = render(<PairScanScreen />);
    const scannerLayout = () => screen.getByTestId("camera").parentElement!.parentElement!;
    expect(scannerLayout().style.flexDirection).toBe("column");
    scanner.window = { width: 785, height: 360 };
    rerender(<PairScanScreen />);
    expect(scannerLayout().style.flexDirection).toBe("row");
    expect(scannerLayout().contains(screen.getByText(/^Scan /))).toBe(true);
    scanner.window = { width: 360, height: 785 };
    rerender(<PairScanScreen />);
    expect(scannerLayout().style.flexDirection).toBe("column");
  });

  it("fits a square to the actual preview even when its height changes within one window", () => {
    scanner.window = { width: 785, height: 360 };
    const { rerender } = render(<PairScanScreen />);
    for (const layout of [
      { width: 480, height: 240 },
      { width: 480, height: 162 },
    ]) {
      scanner.layout = layout;
      rerender(<PairScanScreen />);
      const frame = screen.getByTestId("pair-scan-frame");
      const edge = Number.parseFloat(frame.style.width);
      expect(edge).toBeGreaterThan(0);
      expect(edge).toBeLessThan(Math.min(layout.width, layout.height));
      expect(frame.style.width).toBe(frame.style.height);
    }
  });

  it.each([true, false])("releases the probe and saves only while still on screen (leave=%s)", async (leave) => {
    const url =
      "#offer=" +
      Buffer.from(
        JSON.stringify({
          v: 2,
          serverId: "host",
          daemonPublicKeyB64: "key",
          relay: { endpoint: "relay.example:443" },
        }),
      ).toString("base64url");
    const check = Promise.withResolvers<{ client: { close: () => Promise<void> } }>();
    scanner.connect.mockReturnValueOnce(check.promise);
    const { unmount } = render(<PairScanScreen />);
    let pairing: Promise<void> | undefined;
    act(() => {
      pairing = scanner.scan?.({ data: url });
    });
    expect(screen.getByText("Pairing…")).toBeTruthy();
    expect(screen.getByTestId("camera").parentElement!.textContent).toBe("");
    if (leave) unmount();
    const close = vi.fn(async () => {});
    await act(async () => {
      check.resolve({ client: { close } });
      await pairing;
    });
    expect(close).toHaveBeenCalledOnce();
    expect(scanner.save).toHaveBeenCalledTimes(leave ? 0 : 1);
  });
});
