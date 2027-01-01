/** @vitest-environment jsdom */
import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { getIdeaLibrary, removeIdeaLibrary } from "@/stores/local-ideas";
import { IdeaEditor, type Editor } from "./idea-editor";
import { IdeaSync } from "./idea-sync";
import { useIdeas } from "./use-ideas";

const runtime = vi.hoisted(() => ({
  online: false,
  visible: true,
  client: {
    getLastServerInfoMessage: () => ({
      capabilities: { tasks: true, ideas: true, ideaAgentSessions: true, ideaRecovery: true, taskRecovery: true, taskScheduler: true },
    }),
    schedules: { ideas: vi.fn() },
  },
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHosts: () => [{ serverId: "a", label: "Alpha" }],
  useHostRuntimeClient: () => runtime.client,
  useHostRuntimeIsConnected: () => runtime.online,
  useHostAvailability: () => (runtime.online ? "online" : "offline"),
  getHostRuntimeStore: () => ({ getClient: () => runtime.client, getSnapshot: () => ({}) }),
  isHostRuntimeConnected: () => runtime.online,
}));
vi.mock("@/hooks/use-app-visible", () => ({ useAppVisible: () => runtime.visible }));
vi.mock("@/stores/local-ideas", () => import("@/stores/local-ideas.native"));
vi.mock("expo-sqlite", () => ({
  openDatabaseSync: () => {
    // Node 22 omits node:sqlite from the builtins Vitest externalizes for jsdom.
    const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
    const db = new DatabaseSync(":memory:");
    return {
      execSync: (sql: string) => db.exec(sql),
      runSync: (sql: string, ...args: string[]) => db.prepare(sql).run(...args),
      getFirstSync: (sql: string, ...args: string[]) => db.prepare(sql).get(...args),
    };
  },
}));
vi.mock("@/components/adaptive-modal-sheet", async () => ({
  AdaptiveModalSheet: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
  AdaptiveTextInput: (await import("react-native")).TextInput,
}));
vi.mock("@/components/ui/button", () => ({
  Button: ({
    testID,
    disabled,
    onPress,
    children,
  }: React.PropsWithChildren<{
    testID?: string;
    disabled: boolean;
    onPress: () => void;
  }>) => (
    <button data-testid={testID} disabled={disabled} onClick={onPress}>
      {children}
    </button>
  ),
}));
vi.mock("@/hooks/use-providers-snapshot", () => ({ useProvidersSnapshot: () => ({}) }));
vi.mock("@/stores/session-store", () => ({ useSessionStore: () => undefined }));
vi.mock("react-native-unistyles", () => ({
  StyleSheet: { create: () => ({}) },
  useUnistyles: () => ({ theme: { colors: {} } }),
}));

const rpc = runtime.client.schedules.ideas;
const entry = {
  id: "local",
  title: "fix",
  prompt: "code",
  version: 1,
  createdAt: "",
  updatedAt: "",
  runs: [],
};
let cache: QueryClient;
beforeEach(() => {
  cache = new QueryClient();
  runtime.online = false;
  runtime.visible = true;
  rpc.mockReset();
});
afterEach(() => {
  cleanup();
  cache.clear();
  removeIdeaLibrary("a");
  vi.useRealTimers();
});

function Form({ editor }: { editor: Editor }) {
  const state = useIdeas("a", false);
  return (
    <IdeaEditor state={state} host="Alpha" serverId="a" editor={editor} save={state.save} close={() => {}} />
  );
}
const page = (editor?: Editor) => (
  <QueryClientProvider client={cache}>
    <IdeaSync />
    {editor && <Form editor={editor} />}
  </QueryClientProvider>
);

it("autosaves unfinished text, restores spacing and flushes a local save with the page closed", async () => {
  const book = getIdeaLibrary("a")!;
  const view = render(page({ action: "create" }));
  expect(screen.queryByTestId("idea-title")).toBeNull();
  fireEvent.change(screen.getByTestId("idea-prompt"), { target: { value: "  \n " } });
  expect((screen.getByTestId("idea-save") as HTMLButtonElement).disabled).toBe(true);
  fireEvent.change(screen.getByTestId("idea-prompt"), { target: { value: "  中 间\n  code" } });
  expect(book.snapshot().drafts[0].title).toBe("中 间");
  view.rerender(page());
  view.rerender(page({ action: "create" }));
  expect((screen.getByTestId("idea-prompt") as HTMLTextAreaElement).value).toBe("  中 间\n  code");
  fireEvent.click(screen.getByTestId("idea-save"));
  await waitFor(() => expect(book.items()).toHaveLength(1));
  expect(book.snapshot().drafts).toEqual([]);
  expect(rpc).not.toHaveBeenCalled();
  const item = book.items()[0];
  rpc.mockResolvedValueOnce({ ideas: [] }).mockResolvedValueOnce({ ideas: [{ ...item, version: 1 }] });
  runtime.visible = false;
  runtime.online = true;
  view.rerender(page());
  expect(rpc).not.toHaveBeenCalled();
  runtime.visible = true;
  view.rerender(page());
  await waitFor(() => expect(book.snapshot().changes).toHaveLength(0));
  expect(rpc).toHaveBeenLastCalledWith({ action: "create", id: item.id, title: "中 间", prompt: item.prompt });
});

it("updates the automatic title on every edit, including after an offline draft is reopened", async () => {
  const book = getIdeaLibrary("a")!;
  const item = { ...entry, title: "First", prompt: "First\nDetails" };
  book.receive([item], true);
  const editor = { action: "edit", item } as const;
  const view = render(page(editor));
  expect(screen.queryByTestId("idea-title")).toBeNull();
  fireEvent.change(screen.getByTestId("idea-prompt"), { target: { value: "Second" } });
  view.rerender(page());
  view.rerender(page(editor));
  const prompt = "\n  Third\n  Details";
  fireEvent.change(screen.getByTestId("idea-prompt"), { target: { value: prompt } });
  fireEvent.click(screen.getByTestId("idea-save"));
  await waitFor(() => expect(book.items()[0]).toMatchObject({ title: "Third", prompt }));
});

it("restores an older title-only draft without letting it submit empty instructions", async () => {
  const book = getIdeaLibrary("a")!;
  book.draft({ key: "create", id: entry.id, title: "Old name", prompt: "" });
  render(page({ action: "create" }));
  expect((screen.getByTestId("idea-save") as HTMLButtonElement).disabled).toBe(true);
  fireEvent.change(screen.getByTestId("idea-prompt"), { target: { value: "Do the work" } });
  fireEvent.click(screen.getByTestId("idea-save"));
  await waitFor(() => expect(book.items()[0]).toMatchObject({ title: "Old name", prompt: "Do the work" }));
});

it("retries a failed host after backoff and never posts a task or duplicates a draft", async () => {
  vi.useFakeTimers();
  const book = getIdeaLibrary("a")!;
  book.queue({ action: "create", id: entry.id, title: entry.title, prompt: entry.prompt });
  runtime.online = true;
  rpc.mockRejectedValueOnce(new Error("unreachable")).mockResolvedValueOnce({ ideas: [entry] });
  await act(async () => {
    render(page());
  });
  expect(book.snapshot().changes[0].error).toBe("unreachable");
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2000);
  });
  expect(book.snapshot().changes).toHaveLength(0);
  expect(rpc.mock.calls.map(([a]) => a.action)).toEqual(["list", "list"]);
});

it("can start typing in an open editor after its local idea synced", async () => {
  const book = getIdeaLibrary("a")!;
  book.queue({ action: "create", id: entry.id, title: entry.title, prompt: entry.prompt });
  const editor = { action: "edit", item: book.items()[0] } as const;
  const view = render(page(editor));
  rpc.mockResolvedValueOnce({ ideas: [] }).mockResolvedValueOnce({ ideas: [entry] });
  runtime.online = true;
  view.rerender(page(editor));
  await waitFor(() => expect(book.snapshot().changes).toHaveLength(0));
  runtime.online = false;
  view.rerender(page(editor));
  fireEvent.change(screen.getByTestId("idea-prompt"), { target: { value: "updated" } });
  expect(book.snapshot().drafts[0].version).toBe(1);
  fireEvent.click(screen.getByTestId("idea-save"));
  await waitFor(() => expect(book.items()[0].prompt).toBe("updated"));
  expect(book.snapshot().changes[0].item).toMatchObject({ id: entry.id, version: 1, title: "fix" });
});

it("retains an offline schedule until explicit confirmation even after a local create is acknowledged", async () => {
  const book = getIdeaLibrary("a")!;
  book.queue({ action: "create", id: entry.id, title: entry.title, prompt: entry.prompt });
  const view = render(page({ action: "schedule", item: book.items()[0] }));
  fireEvent.change(screen.getByTestId("idea-cwd"), { target: { value: "/code" } });
  expect((screen.getByTestId("idea-submit") as HTMLButtonElement).disabled).toBe(true);
  view.rerender(page());
  rpc.mockResolvedValueOnce({ ideas: [] }).mockResolvedValueOnce({ ideas: [entry] });
  runtime.online = true;
  view.rerender(page());
  await waitFor(() => expect(book.snapshot().changes).toHaveLength(0));
  expect(rpc.mock.calls.map(([a]) => a.action)).toEqual(["list", "create"]);
  view.rerender(page({ action: "schedule", item: entry }));
  expect((screen.getByTestId("idea-cwd") as HTMLInputElement).value).toBe("/code");
  rpc.mockResolvedValueOnce({ ideas: [entry] });
  fireEvent.click(screen.getByTestId("idea-submit"));
  await waitFor(() =>
    expect(rpc).toHaveBeenLastCalledWith(
      expect.objectContaining({
        action: "plan",
        version: 1,
        plan: expect.objectContaining({ cwd: "/code" }),
      }),
    ),
  );
  expect(book.snapshot().drafts).toHaveLength(0);
});

it("can clear an explicit task deadline and save a background schedule", async () => {
  runtime.online = true;
  const item = {
    ...entry,
    task: {
      status: "queued",
      plan: {
        cwd: "/code",
        provider: "kimi",
        reserve: 50,
        repeat: "daily",
        zone: "Asia/Shanghai",
        date: "2026-12-27",
        start: "00:00",
        end: "08:00",
        timeoutMinutes: 15,
      },
    },
  };
  getIdeaLibrary("a")!.receive([item], true);
  rpc.mockResolvedValue({ ideas: [item] });
  render(page({ action: "schedule", item }));
  fireEvent.click(screen.getByText("Host default"));
  fireEvent.click(screen.getByText("Catch up once"));
  fireEvent.click(screen.getByText("Keep running"));
  fireEvent.click(screen.getByTestId("idea-submit"));
  await waitFor(() => expect(rpc).toHaveBeenCalledWith(expect.objectContaining({ action: "plan" })));
  const plan = rpc.mock.calls.find(([req]) => req.action === "plan")?.[0].plan;
  expect(plan).toEqual({ ...item.task.plan, timeoutMinutes: undefined, catchUp: true, keepRunning: true });
});

it("defaults interval tasks with verification to recovery and preserves explicit opt-outs", async () => {
  runtime.online = true;
  const plan = {
    cwd: "/code", provider: "kimi", reserve: 50, repeat: "interval", intervalMinutes: 120,
    zone: "UTC", date: "2026-12-27", start: "00:00", end: "08:00", attempts: 2, check: "make ci",
  };
  const item = { ...entry, task: { status: "queued", plan } };
  getIdeaLibrary("a")!.receive([item], true);
  rpc.mockResolvedValue({ ideas: [item] });
  render(page({ action: "schedule", item }));
  expect(screen.getByText(/Only the latest missed run/)).toBeTruthy();
  expect(screen.getByText(/A separate process continues/)).toBeTruthy();
  fireEvent.click(screen.getByText("Skip"));
  fireEvent.click(screen.getByText("Interrupt"));
  fireEvent.click(screen.getByTestId("idea-submit"));
  await waitFor(() => expect(rpc).toHaveBeenCalledWith(expect.objectContaining({ action: "plan" })));
  const sent = rpc.mock.calls.find(([req]) => req.action === "plan")?.[0].plan;
  expect(sent).toEqual({ ...plan, catchUp: false, keepRunning: false });
});

it("lets users explicitly clear unsupported recovery options on an older host", async () => {
  runtime.online = true;
  const info = vi.spyOn(runtime.client, "getLastServerInfoMessage").mockReturnValue({
    capabilities: { tasks: true, ideas: true, ideaAgentSessions: true, ideaRecovery: false, taskRecovery: false, taskScheduler: false },
  });
  try {
    const plan = {
      cwd: "/code", provider: "kimi", reserve: 50, repeat: "daily", zone: "Asia/Shanghai",
      date: "2026-12-27", start: "00:00", end: "08:00", catchUp: true, keepRunning: true,
    };
    const item = { ...entry, task: { status: "queued", plan } };
    getIdeaLibrary("a")!.receive([item], true);
    rpc.mockResolvedValue({ ideas: [item] });
    render(page({ action: "schedule", item }));
    fireEvent.click(screen.getByTestId("idea-submit"));
    expect(rpc).not.toHaveBeenCalledWith(expect.objectContaining({ action: "plan" }));
    fireEvent.click(screen.getByText("Remove recovery options"));
    fireEvent.click(screen.getByTestId("idea-submit"));
    await waitFor(() => expect(rpc).toHaveBeenCalledWith(expect.objectContaining({ action: "plan" })));
    const sent = rpc.mock.calls.find(([req]) => req.action === "plan")?.[0].plan;
    expect(sent).toEqual({ ...plan, catchUp: undefined, keepRunning: undefined });
  } finally {
    info.mockRestore();
  }
});

it("keeps a one-off run separate from a schedule draft and only submits after confirmation", async () => {
  const book = getIdeaLibrary("a")!;
  runtime.online = true;
  rpc.mockResolvedValue({ ideas: [entry] });
  await book.refresh(async () => [entry], true);
  runtime.online = false;
  const view = render(page({ action: "run", item: entry }));
  expect(screen.queryByTestId("idea-date")).toBeNull();
  expect(screen.queryByTestId("idea-repeat-daily")).toBeNull();
  fireEvent.change(screen.getByTestId("idea-cwd"), { target: { value: "~/project" } });
  expect((screen.getByTestId("idea-submit") as HTMLButtonElement).disabled).toBe(true);
  view.rerender(page());
  view.rerender(page({ action: "schedule", item: entry }));
  expect(screen.getByTestId("idea-date")).toBeTruthy();
  fireEvent.change(screen.getByTestId("idea-cwd"), { target: { value: "/other" } });
  view.rerender(page());
  runtime.online = true;
  view.rerender(page({ action: "run", item: entry }));
  expect((screen.getByTestId("idea-cwd") as HTMLInputElement).value).toBe("~/project");
  expect(rpc.mock.calls.every(([a]) => a.action === "list")).toBe(true);
  fireEvent.click(screen.getByTestId("idea-submit"));
  await waitFor(() =>
    expect(rpc).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "plan",
        version: 1,
        id: "local",
        plan: expect.objectContaining({ repeat: "now", cwd: "~/project", agentSession: true }),
      }),
    ),
  );
  await waitFor(() => expect(book.snapshot().drafts.map((d) => d.key)).toEqual(["schedule:local"]));
});

it("saves host-scoped prerequisites and priority on a scheduled task", async () => {
  runtime.online = true;
  const plan = {
    cwd: "/code", provider: "kimi", reserve: 50, repeat: "daily", zone: "Asia/Shanghai",
    date: "2026-12-27", start: "00:00", end: "08:00",
  };
  const item = { ...entry, task: { status: "queued", plan } };
  getIdeaLibrary("a")!.receive([item], true);
  rpc.mockImplementation(async (req) => req.action === "overview"
    ? { tasks: [{ source: "schedule", id: "123", title: "Compile" }] }
    : { ideas: [item] });
  render(page({ action: "schedule", item }));
  fireEvent.click(screen.getByText("Advanced options"));
  fireEvent.click(screen.getByText("High"));
  fireEvent.click(screen.getByText("Choose prerequisites"));
  fireEvent.click(await screen.findByText("Compile"));
  fireEvent.click(screen.getByTestId("idea-submit"));
  await waitFor(() => expect(rpc).toHaveBeenCalledWith(expect.objectContaining({
    action: "plan", plan: expect.objectContaining({ priority: 1, dependsOn: ["schedule:123"] }),
  })));
});
