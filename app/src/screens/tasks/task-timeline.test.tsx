/** @vitest-environment jsdom */
import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { TaskTimeline } from "./task-timeline";

const rpc = vi.hoisted(() => vi.fn());
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: () => ({
    schedules: { ideas: rpc },
    getLastServerInfoMessage: () => ({ capabilities: { taskScheduler: true } }),
  }),
}));
vi.mock("../ideas/idea-ui", () => ({ styles: {} }));
vi.mock("@/components/ui/button", () => ({
  Button: ({ onPress, children }: React.PropsWithChildren<{ onPress: () => void }>) => (
    <button onClick={onPress}>{children}</button>
  ),
}));

afterEach(cleanup);

it("loads task history on demand and follows its immutable cursor", async () => {
  const task = {
    source: "schedule", id: "build", serverId: "local", title: "Build", status: "queued",
    cwd: "/project", provider: "pi", host: "Local",
  };
  const startedAt = "2026-12-29T00:00:00Z";
  const run = { status: "succeeded", startedAt, finishedAt: startedAt, summary: "ok" };
  rpc.mockResolvedValueOnce({ history: Array.from({ length: 25 }, (_, i) => ({ ...run, seq: 30 - i })) });
  rpc.mockResolvedValueOnce({ history: [{ ...run, seq: 4, summary: "earlier", activity: {
    heartbeatAt: startedAt, phase: "verifying", recoveries: 1, events: [{ at: startedAt, phase: "verifying" }],
  } }] });
  const client = new QueryClient();
  render(<QueryClientProvider client={client}><TaskTimeline task={task} /></QueryClientProvider>);
  expect(rpc).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Execution history"));
  expect(screen.getByText("schedule:build")).toBeTruthy();
  fireEvent.click(await screen.findByText("Older runs"));
  expect(await screen.findByText("earlier")).toBeTruthy();
  expect(rpc).toHaveBeenLastCalledWith({ action: "history", id: "build", source: "schedule", before: 6 });
  fireEvent.click(screen.getByText("Show timeline"));
  expect(screen.getByText(/verifying/)).toBeTruthy();
  expect(screen.getByText(/Worker restarts/)).toBeTruthy();
  client.clear();
});
