/** @vitest-environment jsdom */
import { DatabaseSync } from "node:sqlite";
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
    getLastServerInfoMessage: () => ({ capabilities: { tasks: true, ideas: true } }),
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
  fireEvent.change(screen.getByTestId("idea-title"), { target: { value: "fix" } });
  fireEvent.change(screen.getByTestId("idea-prompt"), { target: { value: "  中 间\n  code" } });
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
  expect(rpc).toHaveBeenLastCalledWith({ action: "create", id: item.id, title: "fix", prompt: item.prompt });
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
  expect(book.snapshot().changes[0].item).toMatchObject({ id: entry.id, version: 1 });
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
