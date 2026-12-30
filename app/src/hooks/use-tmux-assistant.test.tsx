/**
 * @vitest-environment jsdom
 */
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TextInput } from "react-native";
import { TmuxAssistantNotices } from "@/components/tmux-assistant-notices";
import { AssistantButton, AssistantPanel } from "@/components/tmux-assistant";
import { emptyDraft, paneKey, useTmuxRecoveryStore } from "@/stores/tmux-recovery-store";
import { suggestAction, useTmuxAssistant } from "./use-tmux-assistant";

const assistant = vi.hoisted(() => ({ enabled: true, rpc: vi.fn() }));
const mockSendKeys = vi.fn();
const listen = vi.fn();
const show = vi.fn();
const push = vi.fn();
vi.mock("expo-router", () => ({
  router: { push: (route: unknown) => push(route) },
  useFocusEffect: (callback: () => void) => React.useEffect(callback, [callback]),
}));
vi.mock("@/contexts/toast-context", () => ({ useToast: () => ({ show }) }));
vi.mock("react-native-unistyles", () => ({ StyleSheet: { create: () => ({}) } }));
vi.mock("@/runtime/host-runtime", () => ({
  useHosts: () => [{ serverId: "notices", label: "Work" }],
  useHostRuntimeClient: () => ({ on: listen }),
  getHostRuntimeStore: () => ({
    getClient: () => ({
      getLastServerInfoMessage: () => ({ capabilities: { tmuxAssistant: assistant.enabled } }),
      terminal: { tmuxAssist: assistant.rpc },
      getConnectionState: () => ({ status: "connected" }),
    }),
  }),
}));

const agent = { serverId: "host", serverLabel: "local", paneId: "%0", panePid: 1234, sessionName: "dev" };
function Composer({ serverId = agent.serverId }: { serverId?: string }) {
  const target = { ...agent, serverId };
  const key = paneKey(target);
  const draft = useTmuxRecoveryStore((s) => s.drafts[key] ?? emptyDraft);
  const setText = (text: string) => useTmuxRecoveryStore.getState().update(key, { text });
  const ai = useTmuxAssistant(target, draft, "", vi.fn(), setText, mockSendKeys);
  return <>
    <AssistantPanel ai={ai} />
    <TextInput value={draft.text} placeholder={ai.placeholder} onChangeText={setText} onSubmitEditing={ai.submit} />
    <AssistantButton ai={ai} />
  </>;
}

describe("tmux assistant", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => {
    cleanup();
    useTmuxRecoveryStore.setState({ drafts: {} });
    assistant.rpc.mockReset();
    vi.useRealTimers();
  });

  it("announces only the host, pane and status while viewing another screen", () => {
    const dispose = vi.fn();
    listen.mockReturnValueOnce(dispose);
    const { unmount } = render(<TmuxAssistantNotices />);
    expect(listen).toHaveBeenCalledWith("tmux/pane_changed", expect.any(Function));
    const handler = listen.mock.calls[0][1];
    handler({ payload: { paneIds: ["%4"] } });
    expect(show).not.toHaveBeenCalled();
    handler({ payload: { paneIds: ["%4"], assistantStatus: "review", detail: "private" } });
    expect(show).toHaveBeenCalledWith("Work · tmux %4 · Ready for review");
    const chinese = new Intl.DateTimeFormat("zh-CN");
    const locale = vi.spyOn(Intl, "DateTimeFormat").mockReturnValue(chinese);
    try {
      handler({ payload: { paneIds: ["%4"], assistantStatus: "delivered", detail: "private" } });
      expect(show).toHaveBeenLastCalledWith("已送达终端 · Work · 窗格 4");
    } finally {
      locale.mockRestore();
    }
    unmount();
    expect(dispose).toHaveBeenCalledOnce();
  });

  it("suggests locally and suppresses hints on sensitive screens", () => {
    expect(suggestAction("error: no such file")).toContain("error");
    expect(suggestAction("error: failed\nPassword:")).toBe("");
    expect(suggestAction("Working…")).toContain("progress");
    expect(assistant.rpc).not.toHaveBeenCalled();
  });

  it("shows a review card for AI, preserving the draft while the user edits and cancels", async () => {
    assistant.enabled = true;
    const job = { id: "plan", revision: 2, status: "review", index: 0, detail: "Check this",
      actions: [{ kind: "send_text", value: "please continue" }] };
    assistant.rpc.mockResolvedValueOnce({ job: { status: "" } })
      .mockResolvedValueOnce({ job }).mockResolvedValueOnce({ job: { ...job, status: "cancelled" } });
    await act(async () => { render(<Composer />); });
    const input = screen.getByPlaceholderText(/ask ai/i) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "继续" } });
    await act(async () => { fireEvent.click(screen.getByTestId("tmux-ai")); });
    expect(assistant.rpc).toHaveBeenLastCalledWith(expect.objectContaining({ op: "start", message: "继续",
      target: { paneId: "%0", panePid: 1234, sessionName: "dev" }, mode: "auto", model: "" }));
    expect(screen.getByText("Check this")).toBeDefined();
    fireEvent.click(screen.getByText("Edit"));
    expect(screen.getByText("Review edit")).toBeDefined();
    expect(screen.queryByText("Confirm")).toBeNull();
    await act(async () => { fireEvent.click(screen.getByText("Cancel")); });
    expect(assistant.rpc).toHaveBeenLastCalledWith(expect.objectContaining({ op: "cancel", runId: "plan", revision: 2 }));
    expect(input.value).toBe("继续");
    expect(mockSendKeys).not.toHaveBeenCalled();
  });

  it("names the current agent in Chinese and keeps tmux IDs behind a read-only disclosure", async () => {
    const chinese = new Intl.DateTimeFormat("zh-CN");
    const locale = vi.spyOn(Intl, "DateTimeFormat").mockReturnValue(chinese);
    try {
      const job = { id: "local-target", revision: 1, status: "review", index: 0, program: "codex",
        destination: { paneId: "%0", panePid: 1234, sessionName: "dev" },
        detail: "Submit this prompt to the foreground agent.",
        actions: [{ kind: "send_text", pane: "%0", value: "请检查这份改动" }] };
      assistant.rpc.mockResolvedValue({ job });
      await act(async () => { render(<Composer />); });
      expect(screen.getByText("1. 发送消息给 Codex（当前会话）")).toBeDefined();
      expect(screen.getByText(/发送预览/)).toBeDefined();
      expect(screen.getByText("发送并回车")).toBeDefined();
      expect(screen.getByText("请检查这份改动")).toBeDefined();
      expect(screen.queryByText(/%0|1234|send text/i)).toBeNull();
      fireEvent.click(screen.getByText("查看详情"));
      expect(screen.getByText(/会话 dev · 窗格 %0 · PID 1234/)).toBeDefined();
      fireEvent.click(screen.getByText("收起详情"));
      expect(screen.queryByText(/%0/)).toBeNull();
      expect(assistant.rpc).toHaveBeenCalledTimes(1);
      expect(mockSendKeys).not.toHaveBeenCalled();
    } finally {
      locale.mockRestore();
    }
  });

  it("shows a single warned send for a current-agent message and submits only the reviewed revision", async () => {
    const job = { id: "prompt", revision: 2, status: "confirm", index: 0, program: "codex",
      destination: { paneId: "%0", panePid: 1234, sessionName: "dev" },
      detail: "This message may ask the agent to change data. Check the message and recipient before sending.",
      actions: [{ kind: "send_text", value: "检查部署配置" }] };
    assistant.rpc.mockResolvedValueOnce({ job }).mockResolvedValueOnce({ job: {
      ...job, revision: 3, status: "delivered", detail: "Input delivered", actions: undefined,
    } });
    await act(async () => { render(<Composer />); });
    expect(screen.getByText(job.detail)).toBeDefined();
    expect(screen.queryByText("Confirm again")).toBeNull();
    await act(async () => { fireEvent.click(screen.getByText("Send & Enter")); });
    expect(screen.queryByTestId("tmux-ai-panel")).toBeNull();
    expect(assistant.rpc).toHaveBeenCalledTimes(2);
    expect(assistant.rpc).toHaveBeenLastCalledWith(expect.objectContaining({ op: "confirm", revision: 2, runId: "prompt" }));
    expect(mockSendKeys).not.toHaveBeenCalled();
  });

  it.each([
    ["delivered", "%1", 0], ["delivered", "%0", 1], ["unknown", "%0", 0], ["failed", "%0", 0],
  ] as const)("retains the %s result for pane %s at index %i when it needs attention", async (status, paneId, index) => {
    const job = { id: "result", revision: 5, status, index, detail: "Inspect the destination",
      destination: { paneId, panePid: 1234, sessionName: "dev" } };
    assistant.rpc.mockResolvedValue({ job });
    await act(async () => { render(<Composer />); });
    expect(screen.getByText(job.detail)).toBeDefined();
    if (paneId === "%1") expect(screen.getByText("Open pane")).toBeDefined();
  });

  it("distinguishes each destination, preserves exact inputs and keeps cross-pane warnings visible", async () => {
    const job = { id: "handoff", revision: 3, status: "confirm", index: 1, program: "kimi",
      destination: { paneId: "%63", panePid: 991, sessionName: "ci" },
      detail: "Verify the exact action again.",
      actions: [
        { kind: "run_command", value: "go test ./..." },
        { kind: "send_text", pane: "%63", value: "explain %45", onFailure: true, includeOutput: true },
      ] };
    assistant.rpc.mockResolvedValue({ job });
    await act(async () => { render(<Composer />); });
    expect(screen.getByText("1. Run command in the current session")).toBeDefined();
    expect(screen.getByText("2. If the command fails, send a message to Kimi (session ci)")).toBeDefined();
    expect(screen.getByText("go test ./...")).toBeDefined();
    expect(screen.getByText("explain %45")).toBeDefined();
    expect(screen.getByText("Includes command output")).toBeDefined();
    expect(screen.getByText(job.detail)).toBeDefined();
    expect(screen.queryByText(/%63/)).toBeNull();
    fireEvent.click(screen.getByText("Show details"));
    expect(screen.getByText(/Session ci · Pane %63 · PID 991/)).toBeDefined();
    expect(screen.getByText("Confirm again")).toBeDefined();
    expect(assistant.rpc).toHaveBeenCalledTimes(1);
  });

  it("lets manual takeover preempt a slow status request and ignores stale responses", async () => {
    assistant.enabled = true;
    const job = { id: "job", revision: 4, status: "waiting", index: 0, detail: "Waiting…" };
    let resolve!: (result: unknown) => void;
    assistant.rpc.mockResolvedValueOnce({ job }).mockReturnValueOnce(new Promise((r) => { resolve = r; }))
      .mockResolvedValueOnce({ job: { ...job, status: "cancelled", detail: "Stopped" } });
    await act(async () => { render(<Composer />); });
    await act(async () => { vi.advanceTimersByTime(3100); });
    await act(async () => { fireEvent.click(screen.getByText("Take over")); });
    expect(assistant.rpc).toHaveBeenLastCalledWith(expect.objectContaining({ op: "cancel", runId: "job" }));
    await act(async () => { resolve({ job }); });
    expect(screen.getByText("Stopped")).toBeDefined();
    expect(mockSendKeys).not.toHaveBeenCalled();
  });

  it("opens model settings without uploading a draft, then shows pane history", async () => {
    assistant.rpc.mockResolvedValue({ job: { status: "" }, history: ["delivered · send_key"],
      models: [{ id: "model-one", label: "local · small" }] });
    await act(async () => { render(<Composer />); });
    fireEvent.click(screen.getByTestId("tmux-ai"));
    expect(screen.getByText("Local rules only")).toBeDefined();
    fireEvent.click(screen.getByText("local · small"));
    fireEvent.click(screen.getByText("Assist"));
    fireEvent.click(screen.getByText("10"));
    fireEvent.click(screen.getByText("3"));
    expect(assistant.rpc).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByText("History"));
    expect(screen.getByText("delivered · send_key")).toBeDefined();
    fireEvent.click(screen.getByText("Close"));
    fireEvent.change(screen.getByPlaceholderText(/ask ai/i), { target: { value: "summarize" } });
    await act(async () => { fireEvent.click(screen.getByTestId("tmux-ai")); });
    expect(assistant.rpc).toHaveBeenLastCalledWith(expect.objectContaining({
      op: "start", lines: 10, model: "model-one", mode: "assist", maxSteps: 3,
    }));
    expect(mockSendKeys).not.toHaveBeenCalled();
  });

  it.each(["failed", "needs_model"])("offers setup for %s and only analyzes on a separate tap", async (status) => {
    const detail = status === "failed" ? "Select a host model to interpret this request, or use Direct." : "Choose a model.";
    const job = { id: "old", status, detail };
    assistant.rpc.mockResolvedValue({ job, models: [{ id: "one", label: "api.example · small" }] });
    const view = await act(async () => render(<Composer serverId={status} />));
    const input = screen.getByPlaceholderText(/ask ai/i) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "解释这些输出" } });
    expect(screen.getByText(/Choose model/)).toBeDefined();
    expect(screen.queryByText(detail)).toBeNull();
    fireEvent.click(screen.getByText("Use api.example · small"));
    expect(input.value).toBe("解释这些输出");
    expect(screen.getByText(/Tap ✦ AI/)).toBeDefined();
    expect(assistant.rpc).toHaveBeenCalledTimes(1);
    view.unmount();
    await act(async () => { render(<Composer serverId={status} />); });
    expect(screen.queryByTestId("tmux-ai-panel")).toBeNull();
    await act(async () => { fireEvent.click(screen.getByTestId("tmux-ai")); });
    expect(assistant.rpc).toHaveBeenLastCalledWith(expect.objectContaining({ op: "start", model: "one", message: "解释这些输出" }));
    expect(mockSendKeys).not.toHaveBeenCalled();
  });

  it("opens provider setup on the pane's host and refreshes without sending anything", async () => {
    const job = { id: "setup", status: "needs_model" };
    assistant.rpc.mockResolvedValueOnce({ job }).mockResolvedValue({ job, models: [{ id: "two", label: "local · new" }] });
    await act(async () => { render(<Composer serverId="other" />); });
    fireEvent.click(screen.getByText("Configure providers"));
    expect(push).toHaveBeenCalledWith({ pathname: "/settings/hosts/[serverId]", params: { serverId: "other", section: "assistant" } });
    await act(async () => { fireEvent.click(screen.getByText("Refresh models")); });
    expect(screen.getByText("Use local · new")).toBeDefined();
    expect(assistant.rpc.mock.calls.map(([req]) => req.op)).toEqual(["status", "status"]);
  });

  it.each([
    { status: "" },
    { status: "delivered", id: "previous", index: 0, destination: { paneId: "%0", panePid: 1234, sessionName: "dev" } },
  ])("prompts to replace a removed model after '$status' without redirecting input", async (job) => {
    assistant.rpc.mockResolvedValueOnce({ job, models: [{ id: "one", label: "original" }] })
      .mockResolvedValue({ job, error: "Model changed. Review assistant settings.", models: [{ id: "two", label: "replacement" }] });
    await act(async () => { render(<Composer serverId={"changed-" + job.status} />); });
    fireEvent.click(screen.getByTestId("tmux-ai"));
    fireEvent.click(screen.getByText("original"));
    fireEvent.click(screen.getByText("Close"));
    const input = screen.getByPlaceholderText(/ask ai/i) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "解释一下" } });
    await act(async () => { fireEvent.click(screen.getByTestId("tmux-ai")); });
    expect(screen.getByText(/no longer available/)).toBeDefined();
    fireEvent.click(screen.getByText("Use replacement"));
    expect(input.value).toBe("解释一下");
    expect(assistant.rpc).toHaveBeenCalledTimes(2);
    expect(mockSendKeys).not.toHaveBeenCalled();
  });

  it("defaults to the host's local model and keeps a cloud retry explicit and one-off", async () => {
    const models = [
      { id: "other", label: "other" },
      { id: "primary", label: "LM Studio · local · high", role: "local" },
      { id: "backup", label: "kimi-coding · flash", role: "backup" },
    ];
    const idle = { models, job: { status: "" } };
    assistant.rpc.mockResolvedValueOnce(idle)
      .mockResolvedValueOnce({ models, job: { id: "offline", status: "model_unavailable", model: models[1].label } })
      .mockResolvedValue(idle);
    await act(async () => { render(<Composer serverId="local-model" />); });
    const input = screen.getByPlaceholderText(/ask ai/i) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "解释输出" } });
    const submit = async () => act(async () => { fireEvent.click(screen.getByTestId("tmux-ai")); });
    await submit();
    expect(assistant.rpc).toHaveBeenCalledTimes(2);
    expect(assistant.rpc).toHaveBeenLastCalledWith(expect.objectContaining({ model: "primary" }));
    expect(input.value).toBe("解释输出");
    await act(async () => { fireEvent.click(screen.getByText("Use kimi-coding · flash once")); });
    expect(assistant.rpc).toHaveBeenLastCalledWith(expect.objectContaining({ model: "backup", message: "解释输出" }));
    await submit();
    expect(assistant.rpc).toHaveBeenLastCalledWith(expect.objectContaining({ model: "primary" }));
    expect(mockSendKeys).not.toHaveBeenCalled();
  });

  it("respects local rules only even with a host default", async () => {
    assistant.rpc.mockResolvedValue({ job: { status: "" }, models: [{ id: "q", label: "local", role: "local" }] });
    await act(async () => { render(<Composer serverId="rules" />); });
    fireEvent.click(screen.getByTestId("tmux-ai"));
    fireEvent.click(screen.getByText("Local rules only"));
    fireEvent.click(screen.getByText("Close"));
    fireEvent.change(screen.getByPlaceholderText(/ask ai/i), { target: { value: "继续" } });
    await act(async () => { fireEvent.click(screen.getByTestId("tmux-ai")); });
    expect(assistant.rpc).toHaveBeenLastCalledWith(expect.objectContaining({ model: "" }));
  });

  it("shows the Pi backup separately from persistent model choices", async () => {
    assistant.rpc.mockResolvedValue({ job: { status: "" }, models: [
      { id: "local", label: "LM Studio · test • high", role: "local" },
      { id: "cloud", label: "kimi-coding · flash", role: "backup" },
    ] });
    await act(async () => { render(<Composer serverId="one-off" />); });
    fireEvent.click(screen.getByTestId("tmux-ai"));
    expect(screen.getByText("Backup · kimi-coding · flash · Ask first")).toBeDefined();
    expect(screen.queryByRole("button", { name: /kimi-coding/ })).toBeNull();
    expect(assistant.rpc).toHaveBeenCalledTimes(1);
  });

  it("keeps a fast first draft while the host model list is loading", async () => {
    let resolve!: (result: unknown) => void;
    assistant.rpc.mockReturnValueOnce(new Promise((r) => { resolve = r; }));
    await act(async () => { render(<Composer serverId="slow-models" />); });
    fireEvent.change(screen.getByPlaceholderText(/Type a command/), { target: { value: "first draft" } });
    await act(async () => { fireEvent.click(screen.getByTestId("tmux-ai")); });
    expect(screen.getByText("Loading models…")).toBeDefined();
    await act(async () => { resolve({ job: { status: "" }, models: [{ id: "q", label: "qwen", role: "local" }] }); });
    expect(screen.getByText("Default · qwen")).toBeDefined();
    expect(assistant.rpc).toHaveBeenCalledTimes(1);
    expect((screen.getByPlaceholderText(/ask ai/i) as HTMLInputElement).value).toBe("first draft");
    expect(mockSendKeys).not.toHaveBeenCalled();
  });
});
