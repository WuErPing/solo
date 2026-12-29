/** @vitest-environment jsdom */
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
// Explicit JSX resolution bypasses the web-first Vitest extension order.
import { MathText } from "./math-text.jsx";

const { copy, geometry, theme } = vi.hoisted(() => ({
  copy: vi.fn(async () => true),
  geometry: vi.fn(() => ({ widthPx: 600, heightPx: 32, xml: '<svg fill="currentColor"/>' })),
  theme: { colors: { foreground: "#123456" }, spacing: { 4: 16 } },
}));
vi.mock("expo-clipboard", () => ({ setStringAsync: copy }));
vi.mock("react-native-unistyles", () => ({ useUnistyles: () => ({ theme }) }));
vi.mock("react-native-svg", () => ({
  SvgXml: ({ xml }: { xml: string }) => <span data-testid="equation">{xml}</span>,
}));
vi.mock("./preview-render", () => ({ useRenderedFigure: geometry }));
vi.mock("./diagram-lightbox", () => ({ DiagramLightbox: () => <span>Expanded</span> }));
vi.mock("@/constants/theme", () => ({ Fonts: { mono: "monospace" } }));
vi.mock("@/contexts/sidebar-animation-context", () => ({ useSidebarAnimation: () => ({ openGestureRef: {} }) }));
vi.mock("@/contexts/explorer-sidebar-animation-context", () => ({ useExplorerSidebarAnimationOptional: () => null }));
vi.mock("react-native-gesture-handler", () => ({
  Gesture: { Native: () => ({ blocksExternalGesture: () => ({}) }) },
  GestureDetector: ({ children }: React.PropsWithChildren) => children,
}));
vi.mock("react-native", () => ({
  useWindowDimensions: () => ({ width: 320, scale: 2 }),
  Pressable: ({ onPress, onLongPress, children }: React.PropsWithChildren<{
    onPress: () => void; onLongPress: () => void;
  }>) => <button onClick={onPress} onContextMenu={onLongPress}>{children}</button>,
  ScrollView: ({ children }: React.PropsWithChildren) => <div data-testid="scroller">{children}</div>,
  Text: "span",
  View: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
  Platform: { OS: "android", Version: 34 },
}));

afterEach(cleanup);

it("lets a wide formula scroll, expand and copy its source without markup", () => {
  render(<MathText display tex="x^2" />);
  expect(screen.getByTestId("scroller").textContent).toContain("#123456");
  fireEvent.contextMenu(screen.getByRole("button"));
  expect(copy).toHaveBeenCalledWith("x^2");
  expect(screen.queryByText("Expanded")).toBeNull();
  fireEvent.click(screen.getByRole("button"));
  expect(screen.getByText("Expanded")).toBeTruthy();
});
