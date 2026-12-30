/** @vitest-environment jsdom */
import React from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { PreviewGestureBoundary } from "./preview-gesture-boundary.jsx";

const { left, right, close, block, cancelOutside } = vi.hoisted(() => ({
  left: {}, right: {}, close: {}, block: vi.fn().mockReturnThis(),
  cancelOutside: vi.fn().mockReturnThis(),
}));
vi.mock("@/contexts/sidebar-animation-context", () => ({
  useSidebarAnimationOptional: () => ({ openGestureRef: left }),
}));
vi.mock("@/contexts/explorer-sidebar-animation-context", () => ({
  useExplorerSidebarAnimationOptional: () => ({ openGestureRef: right, closeGestureRef: close }),
}));
vi.mock("react-native-gesture-handler", () => ({
  Gesture: { Native: () => ({ blocksExternalGesture: block, shouldCancelWhenOutside: cancelOutside }) },
  GestureDetector: ({ children }: React.PropsWithChildren) => children,
}));
afterEach(cleanup);

it("protects content against both drawer open gestures and the explorer close gesture", () => {
  const ui = render(<PreviewGestureBoundary><div>Reader</div></PreviewGestureBoundary>);
  expect(ui.getByText("Reader")).toBeTruthy();
  expect(cancelOutside).toHaveBeenCalledWith(false);
  for (const ref of [left, right, close]) expect(block.mock.calls.flat()).toContain(ref);
});
