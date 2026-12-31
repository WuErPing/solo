/**
 * @vitest-environment jsdom
 */
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { StartupSplashScreen } from "./startup-splash-screen";

const motion = vi.hoisted(() => ({
  reduced: false,
  repeat: vi.fn(),
  cancel: vi.fn(),
  delay: vi.fn(),
}));

const platform = vi.hoisted(() => ({ isNative: true, isWeb: false }));
vi.mock("@/constants/platform", () => platform);
vi.mock("@/components/icons/solo-logo", () => ({
  SoloLogo: ({
    color,
    size,
    fadeDuration,
  }: {
    color?: string;
    size: number;
    fadeDuration?: number;
  }) => <div data-testid="logo" data-tint={color} data-size={size} data-fade={fadeDuration} />,
}));
vi.mock("react-native", () => ({
  View: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
  Text: "span",
  ScrollView: "div",
}));
vi.mock("react-native-unistyles", async () => {
  const { theme } = await import("@/styles/theme");
  return {
    StyleSheet: { create: (factory: (t: typeof theme) => unknown) => factory(theme) },
    useUnistyles: () => ({ theme }),
  };
});
vi.mock("react-native-reanimated", () => ({
  default: { View: ({ children }: React.PropsWithChildren) => <div>{children}</div> },
  useSharedValue: (value: number) => ({ value }),
  useAnimatedStyle: vi.fn(),
  useReducedMotion: () => motion.reduced,
  withTiming: vi.fn(),
  withRepeat: motion.repeat,
  withDelay: motion.delay,
  cancelAnimation: motion.cancel,
  Easing: { linear: vi.fn(), inOut: vi.fn(), sin: vi.fn() },
}));
vi.mock("@react-native-masked-view/masked-view", () => ({
  default: ({ children }: React.PropsWithChildren) => <div data-testid="mask">{children}</div>,
}));
vi.mock("react-native-svg", () => ({
  default: () => null,
  Defs: "defs",
  LinearGradient: "linearGradient",
  Rect: "rect",
  Stop: "stop",
}));
vi.mock("@/components/ui/button", () => ({ Button: "button" }));
vi.mock("@/components/desktop/titlebar-drag-region", () => ({ TitlebarDragRegion: () => null }));
vi.mock("@/hooks/use-web-scrollbar-style", () => ({ useWebScrollbarStyle: () => undefined }));
vi.mock("@/desktop/daemon/desktop-daemon", () => ({ getDesktopDaemonLogs: vi.fn() }));
vi.mock("@/utils/open-external-url", () => ({ openExternalUrl: vi.fn() }));
vi.mock("@/constants/theme", () => ({ Fonts: {} }));
vi.mock("expo-clipboard", () => ({}));
vi.mock("lucide-react-native", () => ({
  BookOpen: "i",
  Copy: "i",
  RotateCw: "i",
  TriangleAlert: "i",
}));

afterEach(() => {
  cleanup();
  platform.isNative = true;
  platform.isWeb = false;
  motion.reduced = false;
  vi.clearAllMocks();
});

it("shows the full-color seal under the web splash shimmer", () => {
  platform.isNative = false;
  platform.isWeb = true;
  render(<StartupSplashScreen />);
  const logo = screen.getByTestId("logo");
  expect(logo.getAttribute("data-tint")).toBeNull();
  expect(logo.getAttribute("data-size")).toBe("96");
});

describe("Native startup transition", () => {
  it("keeps the full-color seal at Android splash size without tinting it", () => {
    render(<StartupSplashScreen />);
    const logo = screen.getByTestId("logo");
    expect(logo.getAttribute("data-tint")).toBeNull();
    expect(screen.queryByTestId("mask")).toBeNull();
    expect(logo.getAttribute("data-size")).toBe("80");
    expect(logo.getAttribute("data-fade")).toBe("0");
  });

  it("delays the loading animation and cancels it when the first screen opens", () => {
    const { unmount } = render(<StartupSplashScreen />);
    expect(motion.delay).toHaveBeenCalledOnce();
    expect(motion.delay.mock.calls[0][0]).toBeGreaterThan(0);
    unmount();
    expect(motion.cancel).toHaveBeenCalledOnce();
  });

  it("keeps the logo static when reduced motion is enabled", () => {
    motion.reduced = true;
    render(<StartupSplashScreen />);
    expect(screen.getByTestId("logo")).toBeTruthy();
    expect(motion.repeat).not.toHaveBeenCalled();
  });
});
