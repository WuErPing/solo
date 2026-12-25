/** @vitest-environment jsdom */
import React from "react";
import { expect, it, vi } from "vitest";
import { render } from "@testing-library/react";
import { AdaptiveModalSheet } from "./adaptive-modal-sheet";

const visibility = vi.hoisted(() => vi.fn(() => ({})));
vi.mock("@/components/ui/isolated-bottom-sheet-modal", () => ({
  IsolatedBottomSheetModal: () => null,
  useIsolatedBottomSheetVisibility: visibility,
}));
vi.mock("react-native", () => ({ View: "div", Text: "span", Pressable: "button" }));
vi.mock("@/constants/layout", () => ({ useIsCompactFormFactor: () => true }));
vi.mock("@/constants/platform", () => ({ isWeb: false }));
vi.mock("@/lib/overlay-root", () => ({}));
vi.mock("@/components/file-drop-zone", () => ({}));
vi.mock("@gorhom/bottom-sheet", () => ({ BottomSheetScrollView: "div" }));
vi.mock("lucide-react-native", () => ({ X: () => null }));
vi.mock("react-native-unistyles", () => ({
  StyleSheet: { create: () => ({}) },
  useUnistyles: () => ({ theme: { colors: {} } }),
}));

it("defers native sheet setup until first use and keeps it mounted for dismissal", () => {
  const sheet = (visible: boolean) => (
    <AdaptiveModalSheet visible={visible} title="Edit" onClose={vi.fn()}>
      Body
    </AdaptiveModalSheet>
  );
  const { rerender, unmount } = render(sheet(false));
  expect(visibility).not.toHaveBeenCalled();
  rerender(sheet(true));
  expect(visibility).toHaveBeenLastCalledWith(expect.objectContaining({ visible: true }));
  rerender(sheet(false));
  expect(visibility).toHaveBeenLastCalledWith(expect.objectContaining({ visible: false }));
  unmount();
});
