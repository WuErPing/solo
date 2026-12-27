// @vitest-environment jsdom
import { renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { useExclusiveAction } from "./use-exclusive-action";

it("blocks a second submission across renders and releases the lock after an error", async () => {
  const submit = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue(undefined);
  const { result, rerender } = renderHook(() => useExclusiveAction(submit));
  const first = result.current();
  rerender();
  await result.current();
  await expect(first).rejects.toThrow("offline");
  expect(submit).toHaveBeenCalledTimes(1);
  await result.current();
  expect(submit).toHaveBeenCalledTimes(2);
});
