/** @vitest-environment jsdom */
import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { AgentCenterScreen } from "./agent-center-screen";

const state = vi.hoisted(() => {
  const client = (supported: boolean) => ({
    getLastServerInfoMessage: () => ({ capabilities: { agentCenter: supported } }),
    agents: { center: vi.fn() },
  });
  return {
    hosts: [
      { serverId: "work", label: "Studio" },
      { serverId: "old", label: "Mini" },
      { serverId: "away", label: "Laptop" },
      { serverId: "desk", label: "Desk" },
    ],
    offline: new Set(["away"]),
    listeners: new Set<() => void>(),
    generation: 1,
    clients: { work: client(true), desk: client(true), old: client(false), away: client(true) },
    push: vi.fn(),
    confirm: vi.fn(),
    resolve: vi.fn(),
    select: vi.fn(),
  };
});

vi.mock("@/hooks/use-is-focused", () => ({ useIsFocused: () => true }));
vi.mock("@/hooks/use-app-visible", () => ({ useAppVisible: () => true }));
vi.mock("@/runtime/host-runtime", () => ({
  useHosts: () => state.hosts,
  isHostRuntimeConnected: (snapshot: { id: string }) => !state.offline.has(snapshot.id),
  getHostRuntimeStore: () => ({
    subscribe: (_id: string, listener: () => void) => {
      state.listeners.add(listener);
      return () => state.listeners.delete(listener);
    },
    getClient: (id: keyof typeof state.clients) => state.clients[id],
    getSnapshot: (id: string) => ({ id, clientGeneration: state.generation }),
  }),
}));
vi.mock("@/hooks/use-providers-snapshot", () => ({
  providersSnapshotQueryKey: (id: string) => ["providersSnapshot", id],
  useProvidersSnapshot: () => ({
    supportsSnapshot: true,
    entries: [
      { provider: "kimi", status: "ready", enabled: true },
      { provider: "pi", status: "ready", enabled: false },
    ],
  }),
}));
vi.mock("@/utils/confirm-dialog", () => ({ confirmDialog: state.confirm }));
vi.mock("@/hooks/use-tmux-pane-input", () => ({ resolveLivePane: state.resolve }));
vi.mock("@/stores/tmux-agent-store", () => ({
  useTmuxAgentStore: { getState: () => ({ setSelectedAgent: state.select }) },
}));
vi.mock("expo-router", () => ({ router: { push: state.push } }));
vi.mock("@/components/provider-icons", () => ({ getProviderIcon: () => () => null }));
vi.mock("@/components/headers/back-header", () => ({
  BackHeader: ({ title, rightContent }: { title: string; rightContent: React.ReactNode }) => (
    <header>
      {title}
      {rightContent}
    </header>
  ),
}));
vi.mock("@/components/ui/button", () => ({
  Button: ({
    onPress,
    disabled,
    children,
  }: React.PropsWithChildren<{ onPress: () => void; disabled?: boolean }>) => (
    <button disabled={disabled} onClick={onPress}>
      {children}
    </button>
  ),
}));
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ bottom: 0, left: 0, right: 0 }),
}));
vi.mock("react-native-unistyles", async () => {
  const { theme } = await import("@/styles/theme");
  return {
    StyleSheet: { create: (f: (t: typeof theme) => unknown) => f(theme) },
    useUnistyles: () => ({ theme }),
  };
});
vi.mock("lucide-react-native", () =>
  Object.fromEntries(
    "Monitor RefreshCw Search X ChevronDown ChevronUp Bot"
      .split(" ")
      .map((name) => [name, () => null]),
  ),
);
vi.mock("react-native", () => {
  const View = ({ children }: React.PropsWithChildren) => <div>{children}</div>;
  return {
    View,
    Text: View,
    ScrollView: View,
    Pressable: ({
      onPress,
      disabled,
      accessibilityLabel,
      children,
    }: React.PropsWithChildren<{
      onPress: () => void;
      disabled: boolean;
      accessibilityLabel: string;
    }>) => (
      <button disabled={disabled} aria-label={accessibilityLabel} onClick={onPress}>
        {children}
      </button>
    ),
    TextInput: ({ value, onChangeText }: { value: string; onChangeText: (s: string) => void }) => (
      <input value={value} onChange={(e) => onChangeText(e.target.value)} />
    ),
    FlatList: ({
      data,
      ListHeaderComponent,
      ListEmptyComponent,
      renderItem,
    }: {
      data: unknown[];
      ListHeaderComponent: React.ReactNode;
      ListEmptyComponent: React.ReactNode;
      renderItem: (props: { item: unknown }) => React.ReactNode;
    }) => (
      <>
        {ListHeaderComponent}
        {data.length
          ? data.map((item, i) => <div key={i}>{renderItem({ item })}</div>)
          : ListEmptyComponent}
      </>
    ),
  };
});

const api = state.clients.work.agents.center;
function mount() {
  const query = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const tree = (
    <QueryClientProvider client={query}>
      <AgentCenterScreen />
    </QueryClientProvider>
  );
  const doc = render(tree);
  return () =>
    doc.rerender(
      <QueryClientProvider client={query}>
        <AgentCenterScreen />
      </QueryClientProvider>,
    );
}
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  state.offline.delete("work");
  state.generation = 1;
});

const base = {
  id: "1",
  source: "managed",
  provider: "kimi",
  status: "busy",
  access: "managed",
  agentId: "actual",
  title: "Review",
};
it("separates connected hosts, hides stale actions on disconnect and filters across native identities", async () => {
  api.mockResolvedValue({ entries: [{ ...base, nativeId: "thread-42", cwd: "/notes" }] });
  state.clients.desk.agents.center.mockResolvedValue({
    entries: [{ ...base, title: "Build", provider: "pi", access: "observe" }],
  });
  const redraw = mount();
  expect(await screen.findByText("Review")).toBeTruthy();
  expect(await screen.findByText("Build")).toBeTruthy();
  expect(screen.getByText(/Update Solo/)).toBeTruthy();
  expect(screen.getByText(/Offline/)).toBeTruthy();
  expect(screen.getAllByText(/Disabled/).length).toBeGreaterThan(0);
  expect(state.clients.away.agents.center).not.toHaveBeenCalled();
  expect(state.clients.old.agents.center).not.toHaveBeenCalled();
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "thread-42" } });
  expect(screen.queryByText("Build")).toBeNull();
  fireEvent.click(screen.getByText("Open session"));
  expect(state.push).toHaveBeenCalledWith("/h/work/agent/actual");
  state.offline.add("work");
  redraw();
  expect(screen.queryByText("Open session")).toBeNull();
});

it("confirms resume once, sends only the observed key and opens the returned managed ID", async () => {
  state.clients.desk.agents.center.mockRejectedValue(new Error("Desk timed out"));
  api.mockImplementation(async ({ action }) =>
    action === "list"
      ? { entries: [{ ...base, access: "resume", source: "process", nativeId: "thread-42" }] }
      : { entries: [], agentId: "new session" },
  );
  mount();
  expect(await screen.findByText(/Desk timed out/)).toBeTruthy();
  const button = await screen.findByText("Resume");
  state.confirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  fireEvent.click(button);
  await waitFor(() => expect(state.confirm).toHaveBeenCalled());
  expect(api.mock.calls.filter(([cmd]) => cmd.action === "resume")).toHaveLength(0);
  await waitFor(() => expect(screen.getByText("Resume")).toBeTruthy());
  expect(api).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByText("Resume"));
  fireEvent.click(button);
  await waitFor(() => expect(state.push).toHaveBeenCalledWith("/h/work/agent/new%20session"));
  expect(api.mock.calls.filter(([cmd]) => cmd.action === "resume")).toEqual([
    [{ action: "resume", id: "1" }],
  ]);
});

it("rechecks the exact tmux identity and refuses a replaced pane", async () => {
  const target = { sessionName: "s", paneId: "%3", panePid: 44 };
  api.mockResolvedValue({
    entries: [{ ...base, ...target, source: "tmux", access: "terminal", pid: 99 }],
  });
  state.clients.desk.agents.center.mockResolvedValue({ entries: [] });
  state.resolve
    .mockRejectedValueOnce(new Error("Pane changed"))
    .mockResolvedValueOnce({ ...target, windowName: "main" });
  mount();
  fireEvent.click(await screen.findByText("Open terminal"));
  expect(await screen.findByText("Pane changed")).toBeTruthy();
  expect(state.select).not.toHaveBeenCalled();
  expect(state.push).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Open terminal"));
  await waitFor(() => expect(state.push).toHaveBeenCalledWith("/tmux-pane-xterm"));
  expect(state.resolve).toHaveBeenCalledWith(state.clients.work, { ...target, serverId: "work" });
  expect(api).toHaveBeenCalledWith({ action: "terminal", id: "1" });
  expect(state.select).toHaveBeenCalledWith({
    ...target,
    windowName: "main",
    serverId: "work",
    serverLabel: "Studio",
  });
});

it("rejects a different agent in a shell with the same pane PID", async () => {
  const target = { sessionName: "s", paneId: "%3", panePid: 44 };
  const listed = { ...base, ...target, source: "tmux", access: "terminal", pid: 99 };
  api.mockImplementation(async ({ action }) => ({
    entries: [action === "list" ? listed : { ...listed, pid: 100 }],
  }));
  state.clients.desk.agents.center.mockResolvedValue({ entries: [] });
  state.resolve.mockResolvedValue({ ...target, windowName: "main" });
  mount();
  fireEvent.click(await screen.findByText("Open terminal"));
  expect(await screen.findByText(/Agent changed/)).toBeTruthy();
  expect(state.select).not.toHaveBeenCalled();
  expect(state.push).not.toHaveBeenCalled();
});

it("refetches on a live client swap even when the host stays online", async () => {
  api.mockResolvedValue({ entries: [base] });
  state.clients.desk.agents.center.mockResolvedValue({ entries: [] });
  mount();
  expect(await screen.findByText("Review")).toBeTruthy();
  const previous = state.clients.work;
  const center = vi.fn().mockResolvedValue({ entries: [{ ...base, title: "Next session" }] });
  try {
    act(() => {
      state.clients.work = { ...previous, agents: { center } };
      state.generation++;
      state.listeners.forEach((notify) => notify());
    });
    expect(screen.queryByText("Review")).toBeNull();
    expect(await screen.findByText("Next session")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Refresh agents" }));
    await waitFor(() => expect(center).toHaveBeenCalledTimes(2));
    expect(api).toHaveBeenCalledTimes(1);
  } finally {
    state.clients.work = previous;
  }
});

it("looks up the current client when a refresh fires before a render", async () => {
  api.mockResolvedValueOnce({ entries: [base] }).mockRejectedValue(new Error("disposed"));
  state.clients.desk.agents.center.mockResolvedValue({ entries: [] });
  mount();
  expect(await screen.findByText("Review")).toBeTruthy();
  const previous = state.clients.work;
  const center = vi.fn().mockResolvedValue({ entries: [{ ...base, title: "Current" }] });
  try {
    state.clients.work = { ...previous, agents: { center } };
    fireEvent.click(screen.getByRole("button", { name: "Refresh agents" }));
    expect(await screen.findByText("Current")).toBeTruthy();
    expect(api).toHaveBeenCalledTimes(1);
  } finally {
    state.clients.work = previous;
  }
});
