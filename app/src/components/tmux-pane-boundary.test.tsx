/** @vitest-environment jsdom */
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useTmuxAgentStore } from "@/stores/tmux-agent-store";
import { paneKey, recoveryReady, useTmuxRecoveryStore } from "@/stores/tmux-recovery-store";
import { TmuxPaneBoundary } from "./tmux-pane-boundary";

const { client, connection } = vi.hoisted(() => ({
  client: { tmuxListAgents: vi.fn(), tmuxSendKeys: vi.fn() },
  connection: { connected: true, visible: true },
}));

vi.mock("@/runtime/host-runtime", () => ({
  useHosts: () => [{ serverId: "a", label: "Local" }],
  useHostRuntimeClient: () => client,
  useHostRuntimeIsConnected: () => connection.connected,
  useHostAvailability: () => connection.connected ? "online" : "offline",
}));
vi.mock("@/hooks/use-app-visible", () => ({ useAppVisible: () => connection.visible }));
vi.mock("expo-router", () => ({ router: { replace: vi.fn() } }));
vi.mock("react-native-unistyles", () => ({ useUnistyles: () => ({ theme: { colors: {} } }) }));

const target = { serverId: "a", sessionName: "work", paneId: "%1", panePid: 70 };
const key = paneKey(target);
const view = <TmuxPaneBoundary><span>Terminal ready</span></TmuxPaneBoundary>;

afterEach(() => {
  cleanup();
  useTmuxAgentStore.getState().setSelectedAgent(null);
  useTmuxRecoveryStore.setState({ drafts: {} });
  connection.connected = true;
  connection.visible = true;
  vi.clearAllMocks();
});

describe("TmuxPaneBoundary", () => {
  it("validates the persisted pane and restores unconfirmed input without sending", async () => {
    await recoveryReady;
    useTmuxRecoveryStore.getState().select(target);
    useTmuxRecoveryStore.getState().update(key, { text: "deploy", status: "sending" });
    const saved = sessionStorage.getItem("tmux-pane-recovery-v1");
    useTmuxRecoveryStore.setState({ drafts: {}, target: null });
    sessionStorage.setItem("tmux-pane-recovery-v1", saved!);
    await useTmuxRecoveryStore.persist.rehydrate();
    client.tmuxListAgents.mockResolvedValue({ otherPanes: [target] });
    render(view);
    expect(await screen.findByText("Terminal ready")).toBeDefined();
    expect(useTmuxAgentStore.getState().selectedAgent).toMatchObject(target);
    expect(useTmuxRecoveryStore.getState().drafts[key]).toEqual({ text: "deploy", status: "unknown" });
    expect(client.tmuxSendKeys).not.toHaveBeenCalled();
  });

  it("never displays a previously validated pane during reconnect verification", async () => {
    useTmuxRecoveryStore.getState().select(target);
    client.tmuxListAgents.mockResolvedValueOnce({ agents: [target] });
    const { rerender } = render(view);
    expect(await screen.findByText("Terminal ready")).toBeDefined();
    connection.connected = false;
    rerender(<TmuxPaneBoundary>Terminal ready</TmuxPaneBoundary>);
    expect(screen.getByText(/offline/)).toBeDefined();
    connection.connected = true;
    client.tmuxListAgents.mockResolvedValueOnce({ agents: [] });
    rerender(view);
    expect(screen.queryByText("Terminal ready")).toBeNull();
    expect(await screen.findByText(/pane changed/i)).toBeDefined();
  });

  it("blocks recycled ids, exposes recovery and validates again on retry", async () => {
    useTmuxRecoveryStore.getState().select(target);
    useTmuxRecoveryStore.getState().update(key, { text: "deploy" });
    client.tmuxListAgents.mockResolvedValueOnce({ agents: [{ ...target, panePid: 99 }] });
    render(view);
    expect(await screen.findByText(/pane changed/i)).toBeDefined();
    expect(screen.queryByText("Terminal ready")).toBeNull();
    expect(screen.getByText("Copy draft")).toBeDefined();
    expect(screen.getByText("Choose pane")).toBeDefined();
    expect(screen.getByText("Return to project")).toBeDefined();
    client.tmuxListAgents.mockResolvedValue({ agents: [target] });
    fireEvent.click(screen.getByText("Retry"));
    expect(await screen.findByText("Terminal ready")).toBeDefined();
  });
});
