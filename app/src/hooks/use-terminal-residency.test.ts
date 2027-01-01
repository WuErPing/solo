/** @vitest-environment jsdom */
import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { useTerminalResidency } from "./use-terminal-residency";

it("keeps short background sessions and releases the terminal after a minute", () => {
  vi.useFakeTimers();
  try {
    const { result, rerender, unmount } = renderHook(useTerminalResidency, { initialProps: true });
    rerender(false);
    act(() => vi.advanceTimersByTime(50_000));
    expect(result.current).toBe(true);
    rerender(true);
    rerender(false);
    act(() => vi.advanceTimersByTime(20_000));
    expect(result.current).toBe(true);
    act(() => vi.advanceTimersByTime(40_000));
    expect(result.current).toBe(false);
    rerender(true);
    expect(result.current).toBe(true);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  } finally { vi.useRealTimers(); }
});
