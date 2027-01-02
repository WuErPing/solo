/** @vitest-environment jsdom */
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useTmuxCapturePane } from "@/hooks/use-tmux-capture-pane";
import { useTmuxPaneInput } from "@/hooks/use-tmux-pane-input";
import { useTmuxAgentStore } from "@/stores/tmux-agent-store";
import { paneKey, recoveryReady, useTmuxRecoveryStore } from "@/stores/tmux-recovery-store";
import { TmuxPaneBoundary } from "./tmux-pane-boundary";
import { TmuxPaneLoading } from "./tmux-pane-loading";
import { TmuxPaneVerified } from "@/contexts/tmux-pane-verified";

const replacement = vi.hoisted(() => vi.fn());
const { client, connection } = vi.hoisted(() => ({
  client: {
    tmuxListAgents: vi.fn(), tmuxSendKeys: vi.fn(), tmuxCapturePane: vi.fn(),
    getConnectionState: () => ({ status: "connected" }),
  },
  connection: { connected: true, visible: true, recovering: false },
}));

vi.mock("@/runtime/host-runtime", () => ({
  useHosts: () => [{ serverId: "a", label: "Local" }],
  useHostRuntimeClient: () => replacement() ?? client,
  useHostRuntimeIsConnected: () => connection.connected,
  useHostAvailability: () => connection.connected ? "online" : connection.recovering ? "reconnecting" : "offline",
  getHostRuntimeStore: () => ({ getClient: () => replacement() ?? client, getSnapshot: () => ({}) }),
  isHostRuntimeConnected: () => connection.connected,
}));
vi.mock("@/hooks/use-app-visible", () => ({ useAppVisible: () => connection.visible }));
vi.mock("expo-router", () => ({ router: { replace: vi.fn() } }));
vi.mock("react-native-unistyles", () => ({ useUnistyles: () => ({ theme: { colors: { terminal: {} } } }) }));
vi.mock("./headers/back-header", () => ({ BackHeader: () => null }));

const target = { serverId: "a", sessionName: "work", paneId: "%1", panePid: 70 };
const key = paneKey(target);
const view = <TmuxPaneBoundary><span>Terminal ready</span></TmuxPaneBoundary>;
const selection = {
  ...target, paneIndex: 0, currentCmd: "sh", workingDir: "/", windowName: "main", serverLabel: "Local",
};

function Terminal() {
  const capture = useTmuxCapturePane(target.serverId, target.paneId, true, undefined, key);
  const input = useTmuxPaneInput(selection, capture.refetch, { program: "", guard: "", blocked: !!capture.verifying || !!capture.error });
  return <>
    <span>{capture.content}</span>
    <input aria-label="Draft" value={input.inputText} onChange={(e) => input.setInputText(e.target.value)} />
    <button disabled={input.disabled} onClick={input.submit}>Send</button>
    <button onClick={() => void input.sendKeys("x", false, "raw")}>Raw</button>
    <button onClick={capture.refetch}>Refresh</button>
    <button onClick={capture.reconnect}>Recheck</button>
    <button onClick={capture.loadMoreHistory}>Earlier</button>
    <button onClick={capture.releaseHistory}>Latest</button>
    <button onClick={() => capture.setAutoRefresh(false)}>Pause</button>
    {capture.error && <span>Capture failed</span>}
    <button onClick={() => capture.setReadingHistory?.(!capture.readingHistory)}>History</button>
    {capture.historyBlocked && <span>Read only</span>}
  </>;
}

function deferCheck() {
  let finish!: (value: { otherPanes: typeof selection[] }) => void;
  client.tmuxListAgents.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
  return () => finish({ otherPanes: [selection] });
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  useTmuxAgentStore.getState().setSelectedAgent(null);
  useTmuxRecoveryStore.setState({ drafts: {} });
  connection.connected = true;
  connection.visible = true;
  connection.recovering = false;
  replacement.mockReset();
  vi.clearAllMocks();
});

describe("TmuxPaneBoundary", () => {
  it("only shows progress for a slow capture after verification", () => {
    vi.useFakeTimers();
    const loading = (ready: boolean) => (
      <TmuxPaneVerified.Provider value={ready}><TmuxPaneLoading color="white" /></TmuxPaneVerified.Provider>
    );
    const { rerender, container } = render(loading(false));
    act(() => { vi.advanceTimersByTime(9000); });
    expect(container.childElementCount).toBe(0);
    rerender(loading(true));
    act(() => { vi.advanceTimersByTime(499); });
    expect(container.childElementCount).toBe(0);
    act(() => { vi.advanceTimersByTime(1); });
    expect(screen.getByRole("progressbar")).toBeDefined();
    act(() => { vi.advanceTimersByTime(7500); });
    expect(screen.getByText(/unavailable/)).toBeDefined();
  });

  it("opens a selected pane silently and keeps the same terminal through foreground and transient reconnect checks", async () => {
    await recoveryReady;
    useTmuxAgentStore.getState().setSelectedAgent(selection);
    const restore = deferCheck();
    const cache = new QueryClient();
    const page = () => <QueryClientProvider client={cache}>
      <TmuxPaneBoundary><Terminal /></TmuxPaneBoundary>
    </QueryClientProvider>;
    client.tmuxCapturePane.mockResolvedValue({ content: "original" });
    const { rerender } = render(page());
    await waitFor(() => expect(client.tmuxListAgents).toHaveBeenCalledOnce());
    expect(screen.queryByText(/checking pane/i)).toBeNull();
    const draft = screen.getByLabelText("Draft");
    fireEvent.change(draft, { target: { value: "unsent" } });
    fireEvent.click(screen.getByText("Refresh"));
    expect(client.tmuxCapturePane).not.toHaveBeenCalled();
    await act(async () => restore());
    await screen.findByText("original");
    for (const reconnect of [false, true]) {
      const resume = deferCheck();
      let late!: (result: { content: string }) => void;
      client.tmuxCapturePane.mockReturnValueOnce(new Promise((resolve) => { late = resolve; }));
      fireEvent.click(screen.getByText("Refresh"));
      connection.recovering = reconnect;
      connection.connected = !reconnect;
      connection.visible = reconnect;
      rerender(page());
      expect(screen.getByText("original")).toBeDefined();
      expect(screen.queryByText(/checking pane|reconnecting/i)).toBeNull();
      await act(async () => late({ content: "stale" }));
      expect(cache.getQueriesData({ queryKey: ["tmux-capture-pane"] })[0]?.[1]).toMatchObject({ content: "original" });
      connection.connected = true;
      connection.visible = true;
      rerender(page());
      expect(screen.getByLabelText("Draft")).toBe(draft);
      expect((screen.getByText("Send") as HTMLButtonElement).disabled).toBe(true);
      client.tmuxCapturePane.mockClear();
      fireEvent.click(screen.getByText("Raw"));
      fireEvent.click(screen.getByText("Refresh"));
      expect(client.tmuxCapturePane).not.toHaveBeenCalled();
      expect(client.tmuxSendKeys).not.toHaveBeenCalled();
      expect(screen.getByText("original")).toBeDefined();
      await act(async () => resume());
      expect(client.tmuxCapturePane).toHaveBeenCalledOnce();
      expect((screen.getByText("Send") as HTMLButtonElement).disabled).toBe(false);
      expect(screen.getByDisplayValue("unsent")).toBe(draft);
    }
    expect(client.tmuxListAgents).toHaveBeenCalledTimes(3);
    expect(client.tmuxSendKeys).not.toHaveBeenCalled();
  });

  it("ignores an obsolete foreground check when a new target reuses the pane id", async () => {
    useTmuxRecoveryStore.getState().select(target);
    client.tmuxListAgents.mockResolvedValueOnce({ otherPanes: [selection] });
    const { rerender } = render(view);
    const terminal = await screen.findByText("Terminal ready");
    connection.visible = false;
    rerender(<TmuxPaneBoundary><span>Terminal ready</span></TmuxPaneBoundary>);
    const resume = deferCheck();
    connection.visible = true;
    rerender(view);
    expect(screen.getByText("Terminal ready")).toBe(terminal);
    client.tmuxListAgents.mockResolvedValueOnce({ otherPanes: [selection] });
    act(() => { useTmuxRecoveryStore.getState().select({ ...target, panePid: 99 }); });
    expect(screen.queryByText("Terminal ready")).toBeNull();
    await screen.findByText(/pane changed/i);
    await act(async () => resume());
    expect(screen.queryByText("Terminal ready")).toBeNull();
    expect(screen.getByText(/pane changed/i)).toBeDefined();
  });

  it("persists recent width choices separately from drafts and ignores invalid settings", async () => {
    await recoveryReady;
    const store = useTmuxRecoveryStore;
    store.setState({ widths: {} });
    for (let i = 0; i < 24; i++) store.getState().setWidth("pane-" + i, "wrap");
    store.getState().setWidth(key, "original");
    expect(Object.keys(store.getState().widths)).toHaveLength(20);
    const saved = JSON.parse(sessionStorage.getItem("tmux-pane-recovery-v1")!);
    expect(saved.state.drafts[key]).toBeUndefined();
    saved.state.widths["pane-23"] = "invalid";
    store.setState({ widths: {} });
    sessionStorage.setItem("tmux-pane-recovery-v1", JSON.stringify(saved));
    await store.persist.rehydrate();
    expect(store.getState().widths[key]).toBe("original");
    expect(store.getState().widths["pane-23"]).toBeUndefined();
    store.setState({ widths: {} });
  });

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

  it("does not dispatch a draft if the transport changes between verification and send", async () => {
    useTmuxAgentStore.getState().setSelectedAgent(selection);
    client.tmuxListAgents.mockResolvedValue({ otherPanes: [selection] });
    client.tmuxCapturePane.mockResolvedValue({ content: "first client" });
    const cache = new QueryClient();
    render(<QueryClientProvider client={cache}><TmuxPaneBoundary><Terminal /></TmuxPaneBoundary></QueryClientProvider>);
    await screen.findByText("first client");
    fireEvent.change(screen.getByLabelText("Draft"), { target: { value: "stay local" } });
    const next = { ...client, tmuxSendKeys: vi.fn(), tmuxCapturePane: vi.fn().mockResolvedValue({ content: "second client" }) };
    replacement.mockReturnValue(next);
    fireEvent.click(screen.getByText("Send"));
    await screen.findByText("second client");
    expect(client.tmuxSendKeys).not.toHaveBeenCalled();
    expect(next.tmuxSendKeys).not.toHaveBeenCalled();
    expect(screen.getByDisplayValue("stay local")).toBeDefined();
    expect(client.tmuxListAgents).toHaveBeenCalledTimes(2);
  });

  it("recovers a failed identity check without replaying a draft", async () => {
    useTmuxRecoveryStore.getState().select(target);
    client.tmuxListAgents.mockRejectedValueOnce(new Error("transport closed"))
      .mockResolvedValueOnce({ otherPanes: [selection] });
    render(view);
    expect(await screen.findByText(/Reconnecting/)).toBeDefined();
    expect(await screen.findByText("Terminal ready", {}, { timeout: 2500 })).toBeDefined();
    expect(client.tmuxListAgents).toHaveBeenCalledTimes(2);
    expect(client.tmuxSendKeys).not.toHaveBeenCalled();
  });

  it("edits the saved draft while offline and keeps it local when the host returns", async () => {
    connection.connected = false;
    useTmuxRecoveryStore.getState().select(target);
    const { rerender } = render(view);
    const draft = await screen.findByTestId("tmux-recovery-draft");
    fireEvent.change(draft, { target: { value: "keep locally" } });
    expect(screen.getByText("Reconnect")).toBeDefined();
    expect(client.tmuxListAgents).not.toHaveBeenCalled();
    connection.connected = true;
    client.tmuxListAgents.mockResolvedValueOnce({ otherPanes: [selection] });
    rerender(<TmuxPaneBoundary>Terminal ready</TmuxPaneBoundary>);
    await screen.findByText("Terminal ready");
    expect(useTmuxRecoveryStore.getState().drafts[key].text).toBe("keep locally");
    expect(client.tmuxSendKeys).not.toHaveBeenCalled();
  });

  it("rejects a recycled PID from a legacy capture before showing it or enabling writes", async () => {
    useTmuxAgentStore.getState().setSelectedAgent(selection);
    const recycled = { ...selection, panePid: 71 };
    client.tmuxListAgents.mockResolvedValueOnce({ otherPanes: [selection] })
      .mockResolvedValueOnce({ otherPanes: [recycled] });
    client.tmuxCapturePane.mockResolvedValueOnce({ content: "first" })
      .mockResolvedValueOnce({ content: "wrong process", cursor: { panePid: 71 } });
    const cache = new QueryClient();
    render(<QueryClientProvider client={cache}><TmuxPaneBoundary><Terminal /></TmuxPaneBoundary></QueryClientProvider>);
    await screen.findByText("first");
    fireEvent.click(screen.getByText("Refresh"));
    await screen.findByText(/pane changed/i);
    expect(cache.getQueriesData({ queryKey: ["tmux-capture-pane"] })[0]?.[1]).toMatchObject({ content: "first" });
    expect(screen.queryByText("wrong process")).toBeNull();
    expect(screen.queryByText("Send")).toBeNull();
  });

  it("refreshes paused legacy frames after a failed capture and reconnect", async () => {
    useTmuxAgentStore.getState().setSelectedAgent(selection);
    client.tmuxListAgents.mockResolvedValue({ otherPanes: [selection] });
    client.tmuxCapturePane.mockResolvedValueOnce({ content: "initial" })
      .mockResolvedValueOnce({ error: "connection lost" }).mockResolvedValue({ content: "fresh" });
    render(<QueryClientProvider client={new QueryClient()}><TmuxPaneBoundary><Terminal /></TmuxPaneBoundary></QueryClientProvider>);
    await screen.findByText("initial");
    fireEvent.click(screen.getByText("Pause"));
    fireEvent.click(screen.getByText("Refresh"));
    await screen.findByText("Capture failed");
    fireEvent.click(screen.getByText("Recheck"));
    await screen.findByText("fresh");
    expect(screen.queryByText("Capture failed")).toBeNull();
  });

  it("remembers a private prompt even when a legacy host omits cursor metadata", async () => {
    useTmuxAgentStore.getState().setSelectedAgent(selection);
    client.tmuxListAgents.mockResolvedValue({ otherPanes: [selection] });
    client.tmuxCapturePane.mockResolvedValue({ content: "Password:" });
    const cache = new QueryClient();
    const page = () => <QueryClientProvider client={cache}><TmuxPaneBoundary><Terminal /></TmuxPaneBoundary></QueryClientProvider>;
    const { rerender } = render(page());
    await screen.findByText("Password:");
    connection.connected = false;
    rerender(page());
    expect(screen.getByText(/private input/i)).toBeDefined();
    expect(screen.queryByTestId("tmux-recovery-draft")).toBeNull();
  });

  it("keeps a launch draft local on first check failure, including a deliberate clear", async () => {
    useTmuxAgentStore.getState().setSelectedAgent(selection);
    useTmuxAgentStore.getState().setPaneInputSeed("from launcher");
    client.tmuxListAgents.mockResolvedValueOnce({ agents: [] });
    render(view);
    const local = await screen.findByTestId("tmux-recovery-draft");
    expect(screen.getByDisplayValue("from launcher")).toBe(local);
    fireEvent.change(local, { target: { value: "" } });
    expect(useTmuxAgentStore.getState().paneInputSeed).toBeNull();
    expect(useTmuxRecoveryStore.getState().drafts[key]?.text ?? "").toBe("");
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
    fireEvent.click(screen.getByText("Reconnect"));
    expect(await screen.findByText("Terminal ready")).toBeDefined();
  });
});

it("restores agent controls after displaying a cold first frame", async () => {
  await recoveryReady;
  useTmuxRecoveryStore.getState().select(target);
  const pane = { ...selection, currentCmd: "node" };
  client.tmuxListAgents.mockResolvedValueOnce({ agents: [{ ...pane, agentName: "codex" }] });
  const fast = Object.assign(client, {
    getLastServerInfoMessage: () => ({ capabilities: { tmuxDelta: true, tmuxGrid: true } }),
    terminal: { tmuxCapturePane: vi.fn().mockResolvedValue({
      pane, cursor: { panePid: target.panePid }, content: "first",
    }) },
  });
  const cache = new QueryClient();
  try {
    render(<QueryClientProvider client={cache}><TmuxPaneBoundary><Terminal /></TmuxPaneBoundary></QueryClientProvider>);
    await screen.findByText("first");
    await waitFor(() => expect(useTmuxAgentStore.getState().selectedAgent).toMatchObject({ agentName: "codex" }));
  } finally {
    Reflect.deleteProperty(fast, "terminal");
    Reflect.deleteProperty(fast, "getLastServerInfoMessage");
    cache.clear();
  }
});

it.each(["stay", "jump", "jump after failure"])("keeps paused history read-only through revalidation (%s)", async (action) => {
  await recoveryReady;
  useTmuxAgentStore.getState().setSelectedAgent(selection);
  const frame = { pane: selection, cursor: { panePid: 70, historyLines: 500, rows: 1, y: 0 }, content: "ready" };
  const fast = Object.assign(client, {
    getLastServerInfoMessage: () => ({ capabilities: { tmuxDelta: true, tmuxGrid: true } }),
    terminal: { tmuxCapturePane: vi.fn().mockResolvedValueOnce(frame).mockResolvedValueOnce({ ...frame, content: "deep" }) },
  });
  const cache = new QueryClient({ defaultOptions: { queries: { retryDelay: 1 } } });
  const page = () => <QueryClientProvider client={cache}><TmuxPaneBoundary><Terminal /></TmuxPaneBoundary></QueryClientProvider>;
  try {
    const { rerender } = render(page());
    await screen.findByText("ready");
    fireEvent.click(screen.getByText("Earlier"));
    await screen.findByText("deep");
    fireEvent.click(screen.getByText("Pause"));
    fireEvent.change(screen.getByLabelText("Draft"), { target: { value: "local" } });
    const failed = action === "jump after failure";
    let finish!: () => void;
    fast.terminal.tmuxCapturePane.mockResolvedValueOnce({ ...frame, content: "Password:" })
      .mockReturnValueOnce(new Promise(resolve => {
        finish = () => resolve(failed ? { error: "expired" } : { ...frame, content: "Password:" });
      }));
    fireEvent.click(screen.getByText("Recheck"));
    await waitFor(() => expect(fast.terminal.tmuxCapturePane).toHaveBeenCalledTimes(4));
    expect((screen.getByText("Send") as HTMLButtonElement).disabled).toBe(true);
    if (failed) {
      fast.terminal.tmuxCapturePane.mockResolvedValueOnce({ error: "expired" });
      await act(async () => finish());
      await screen.findByText("Capture failed");
    }
    if (action !== "stay") {
      let finishLatest!: () => void;
      fast.terminal.tmuxCapturePane.mockReturnValueOnce(new Promise(resolve => {
        finishLatest = () => resolve({ ...frame, content: "Password:" });
      }));
      fireEvent.click(screen.getByText("Latest"));
      if (!failed) await act(async () => finish());
      expect((screen.getByText("Send") as HTMLButtonElement).disabled).toBe(true);
      await act(async () => finishLatest());
    } else await act(async () => finish());
    await screen.findByText("Password:");
    connection.connected = false;
    rerender(page());
    expect(screen.getByText(/private input/i)).toBeDefined();
    expect(screen.queryByTestId("tmux-recovery-draft")).toBeNull();
  } finally {
    Reflect.deleteProperty(fast, "terminal");
    Reflect.deleteProperty(fast, "getLastServerInfoMessage");
    cache.clear();
  }
});

it("opens a verified grid in one request and never lists unrelated panes", async () => {
  await recoveryReady;
  useTmuxAgentStore.getState().setSelectedAgent(selection);
  const fast = Object.assign(client, {
    getLastServerInfoMessage: () => ({ capabilities: { tmuxDelta: true, tmuxGrid: true } }),
    terminal: { tmuxCapturePane: vi.fn().mockResolvedValue({
      pane: selection, cursor: { panePid: target.panePid }, content: "from guarded capture", contentHash: "a",
    }) },
  });
  const cache = new QueryClient();
  try {
    render(<QueryClientProvider client={cache}><TmuxPaneBoundary><Terminal /></TmuxPaneBoundary></QueryClientProvider>);
    await screen.findByText("from guarded capture");
    expect(fast.terminal.tmuxCapturePane).toHaveBeenCalledTimes(1);
    expect(client.tmuxListAgents).not.toHaveBeenCalled();
    let finish!: () => void;
    fast.terminal.tmuxCapturePane.mockImplementationOnce(() => new Promise(resolve => {
      finish = () => resolve({ pane: selection, cursor: { panePid: 70 }, content: "verified again" });
    }));
    fireEvent.click(screen.getByText("History"));
    expect(screen.getByText("Read only")).toBeDefined();
    fireEvent.click(screen.getByText("History"));
    expect(screen.getByText("Read only")).toBeDefined();
    await act(async () => finish());
    await screen.findByText("verified again");
    expect(screen.queryByText("Read only")).toBeNull();
  } finally {
    Reflect.deleteProperty(fast, "terminal");
    Reflect.deleteProperty(fast, "getLastServerInfoMessage");
    cache.clear();
  }
});
