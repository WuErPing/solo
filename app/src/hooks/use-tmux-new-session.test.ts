/** @vitest-environment jsdom */
import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { useTmuxNewSession } from "./use-tmux-new-session";

const { create } = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock("@/runtime/host-runtime", () => ({
  getHostRuntimeStore: () => ({
    getClient: () => ({ tmuxNewSession: create, getConnectionState: () => ({ status: "connected" }) }),
  }),
}));

it("does not duplicate a session after a double tap and a lost receipt", async () => {
  create.mockRejectedValue(new Error("disposed"));
  const { result } = renderHook(useTmuxNewSession);
  await act(async () => {
    const submit = () => result.current.createSession("server", { name: "work" });
    await Promise.all([submit(), submit()]);
  });
  expect(create).toHaveBeenCalledTimes(1);
  expect(result.current.error).toMatch(/check.*session/i);
});
