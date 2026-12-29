/** @vitest-environment jsdom */
import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { SchedulerPanel, TaskActions } from "./scheduler-panel";

const rpc = vi.hoisted(() => vi.fn());
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: () => ({
    schedules: { ideas: rpc },
    getLastServerInfoMessage: () => ({ capabilities: { taskControl: true } }),
  }),
}));
vi.mock("../ideas/idea-ui", () => ({ styles: {} }));
vi.mock("@/components/ui/button", () => ({
  Button: ({ onPress, children }: React.PropsWithChildren<{ onPress: () => void }>) => (
    <button onClick={onPress}>{children}</button>
  ),
}));

afterEach(() => {cleanup(); rpc.mockReset();});

it("shows provider usage and controls the selected host", async () => {
 rpc.mockResolvedValue({error:null});
 render(<QueryClientProvider client={new QueryClient()}>
  <SchedulerPanel serverId="a" label="Studio" snapshot={{mode:"active",running:1,limit:4,waiting:3,day:"2026-12-29",estimatedMicros:250000,
  providers:[{provider:"pi",running:1,limit:4,reserved:2,dailyLimit:7,succeeded:1,failed:0,recoveries:1}],
  workflows:[{name:"Report",status:"ready"}]}}/>
 </QueryClientProvider>);
 fireEvent.click(screen.getByText("Manage"));
 expect(screen.getByText(/2 of 7/)).toBeTruthy();
 fireEvent.click(screen.getByText("Drain"));
 await waitFor(()=>expect(rpc).toHaveBeenCalledWith({action:"dispatch",mode:"draining"}));
});
it("preflights without dispatch and only retries against the inspected revision", async () => {
 rpc.mockResolvedValueOnce({checks:["Offline check"]}).mockResolvedValueOnce({error:"Task changed"});
 render(<QueryClientProvider client={new QueryClient()}>
  <TaskActions task={{serverId:"a",host:"Studio",id:"build",title:"Build",source:"schedule",status:"queued",provider:"pi",cwd:"/work",runNow:true,retrySafe:true,revision:"abc"}}/>
 </QueryClientProvider>);
 fireEvent.click(screen.getByText("Preflight"));
 expect(await screen.findByText("Offline check")).toBeTruthy();
 fireEvent.click(screen.getByText("Retry safely"));
 expect(rpc).toHaveBeenCalledTimes(1);
 fireEvent.click(screen.getByText("Confirm run"));
 expect(await screen.findByText("Task changed")).toBeTruthy();
 expect(rpc).toHaveBeenLastCalledWith({action:"retrySafe",source:"schedule",id:"build",expected:"abc"});
});

it("keeps an unconfirmed standby pause visible and allows a retry", async () => {
  rpc.mockResolvedValue({ error: null });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <SchedulerPanel
        serverId="host"
        label="Local"
        snapshot={{
          mode: "drained", running: 0, limit: 4, waiting: 0, day: "2026-12-29", estimatedMicros: 0,
          warning: "Standby pause not confirmed.",
        }}
      />
    </QueryClientProvider>,
  );
  expect(screen.getByText("Standby pause not confirmed.")).toBeTruthy();
  fireEvent.click(screen.getByText("Manage"));
  fireEvent.click(screen.getByText("Retry pause"));
  await waitFor(() => expect(rpc).toHaveBeenCalledWith({ action: "dispatch", mode: "draining" }));
});
