// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { useAppVisible } from "./use-app-visible";

const state = vi.hoisted(() => ({
  visible: true,
  remove: vi.fn(),
  listen: vi.fn(),
}));
vi.mock("@/constants/platform", () => ({ isWeb: true }));
vi.mock("@/utils/app-visibility", () => ({ getIsAppActivelyVisible: () => state.visible }));
vi.mock("react-native", () => ({ AppState: { addEventListener: state.listen } }));

it("shares listeners and rechecks foreground state across gaps between screens", () => {
  state.listen.mockReturnValue({ remove: state.remove });
  const first = renderHook(useAppVisible);
  const second = renderHook(useAppVisible);
  expect(state.listen).toHaveBeenCalledTimes(1);
  first.unmount();
  expect(state.remove).not.toHaveBeenCalled();
  state.visible = false;
  act(() => window.dispatchEvent(new Event("blur")));
  expect(second.result.current).toBe(false);
  second.unmount();
  expect(state.remove).toHaveBeenCalledTimes(1);
  state.visible = true;
  const third = renderHook(useAppVisible);
  expect(third.result.current).toBe(true);
  third.unmount();
});
