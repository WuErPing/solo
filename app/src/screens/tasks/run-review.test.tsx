/** @vitest-environment jsdom */
import React from "react";
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RunReview } from "./run-review";
import { useTaskReviews } from "@/stores/task-reviews";

const request = vi.hoisted(() => vi.fn());
vi.mock("../ideas/idea-sync", () => ({ requestIdeas: () => request }));
vi.mock("@/runtime/host-runtime", () => ({ useHostRuntimeClient: () => ({}), useHostRuntimeIsConnected: () => true }));
vi.mock("../ideas/idea-ui", () => ({ styles: {} }));
vi.mock("@/components/ui/button", () => ({
  Button: ({ onPress, children }: React.PropsWithChildren<{ onPress: () => void }>) =>
    <button onClick={onPress}>{children}</button>,
}));
vi.mock("@react-native-async-storage/async-storage", () => ({
  default: { getItem: async () => null, setItem: async () => {} },
}));

const run = {
  source: "idea", taskId: "job", seq: 7, id: "r7", status: "completed", summary: "Done",
  startedAt: "2026-12-31T08:30:00Z", finishedAt: "2026-12-31T08:32:00Z",
};
function show(serverId = "mac", row = run) {
  return render(<QueryClientProvider client={new QueryClient()}>
    <RunReview serverId={serverId} run={row} />
  </QueryClientProvider>);
}
afterEach(() => {
  cleanup();
  request.mockReset();
  useTaskReviews.getState().forget("mac");
});

it("requests evidence only on demand and displays the exact attempt, not a later one", async () => {
  request.mockResolvedValue([{ id: "job", runs: [
    { ...run, id: "newer", attempts: [{ status: "rejected", feedback: "unrelated" }] },
    { ...run, attempts: [{ status: "passed", feedback: "18 checks passed" }] },
  ] }]);
  show();
  expect(request).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Review run"));
  expect(await screen.findByText("18 checks passed")).toBeTruthy();
  expect(screen.queryByText("unrelated")).toBeNull();
  expect(screen.getByText("Verification passed")).toBeTruthy();
});

it("keeps a missing verdict explicit and limits local review marks to the exact host and run", async () => {
  request.mockResolvedValue([]);
  const first = show();
  fireEvent.click(screen.getByText("Review run"));
  expect(await screen.findByText(/No verification result/)).toBeTruthy();
  fireEvent.click(screen.getByText("Mark reviewed"));
  expect(screen.getByText(/Reviewed on this device/)).toBeTruthy();
  first.unmount();
  show("pc");
  show("mac", { ...run, id: "r8" });
  expect(screen.queryByText(/Reviewed on this device/)).toBeNull();
  show();
  expect(screen.getByText(/Reviewed on this device/)).toBeTruthy();
});

it("never offers to review an unfinished run", () => {
  show("mac", { ...run, status: "running", finishedAt: "" });
  expect(screen.queryByText("Review run")).toBeNull();
});

it("does not apply a verdict from a record with a different finish time", async () => {
  request.mockResolvedValue([{ id: run.taskId, runs: [
    { ...run, finishedAt: "2026-12-31T08:40:00Z", attempts: [{ status: "passed" }] },
  ] }]);
  show();
  fireEvent.click(screen.getByText("Review run"));
  expect(await screen.findByText(/No verification result/)).toBeTruthy();
  expect(screen.queryByText("Verification passed")).toBeNull();
});

it("can undo a local mark without asking a legacy schedule for Idea verification", async () => {
  show("mac", { ...run, source: "schedule" });
  fireEvent.click(screen.getByText("Review run"));
  fireEvent.click(screen.getByText("Mark reviewed"));
  fireEvent.click(screen.getByText("Undo review"));
  expect(screen.queryByText("Reviewed on this device")).toBeNull();
  expect(request).not.toHaveBeenCalled();
});
