// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { usePagePreview } from "./use-page-preview";

const host = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  const client = {
    isConnected: true,
    subscribeConnectionStatus(fn: () => void) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    on: () => () => {},
    workspaces: { previewPage: vi.fn() },
  };
  return {
    client,
    connect(value: boolean) {
      client.isConnected = value;
      listeners.forEach(fn => fn());
    },
  };
});

vi.mock("expo-crypto", () => ({ getRandomBytes: (size: number) => crypto.getRandomValues(new Uint8Array(size)) }));
vi.mock("@/hooks/use-app-visible", () => ({ useAppVisible: () => true }));
vi.mock("@/stores/session-store", () => ({
  useSessionStore: (get: (state: unknown) => unknown) => get({ sessions: { host: { client: host.client } } }),
}));

afterEach(() => {
  cleanup();
  host.connect(true);
  vi.resetAllMocks();
});

function reader(path: string, scripts = false) {
  const query = new QueryClient();
  return renderHook((live: boolean) => usePagePreview({
    serverId: "host", cwd: "/workspace", path, scripts,
  }, true, live, 0), {
    initialProps: true,
    wrapper: ({ children }) => <QueryClientProvider client={query}>{children}</QueryClientProvider>,
  });
}

it("retains an offline document during reconnection and applies the fresh response", async () => {
  const rpc = host.client.workspaces.previewPage;
  rpc.mockResolvedValueOnce({ preview: { html: "First", revision: "one" } });
  const page = reader("report.html");
  await waitFor(() => expect(page.result.current.snapshot?.html).toBe("First"));
  act(() => host.connect(false));
  expect(page.result.current.snapshot?.html).toBe("First");
  page.unmount();
  expect(reader("report.html", true).result.current.snapshot).toBeUndefined();
  cleanup();
  const reopen = reader("report.html");
  expect(reopen.result.current.snapshot?.html).toBe("First");
  const read = Promise.withResolvers<unknown>();
  rpc.mockReturnValueOnce(read.promise);
  act(() => host.connect(true));
  expect(reopen.result.current.snapshot?.html).toBe("First");
  read.resolve({ preview: { html: "Second", revision: "two" } });
  await waitFor(() => expect(reopen.result.current.snapshot?.html).toBe("Second"));
});

it("preserves a paused snapshot across connection changes until live refresh resumes", async () => {
  const rpc = host.client.workspaces.previewPage;
  rpc.mockResolvedValue({ preview: { html: "Paused", revision: "one" } });
  const page = reader("frozen.html");
  await waitFor(() => expect(page.result.current.snapshot?.html).toBe("Paused"));
  page.rerender(false);
  rpc.mockClear().mockResolvedValue({ preview: { html: "Fresh", revision: "two" } });
  act(() => host.connect(false));
  act(() => host.connect(true));
  expect(rpc).not.toHaveBeenCalled();
  expect(page.result.current.snapshot?.html).toBe("Paused");
  page.rerender(true);
  await waitFor(() => expect(page.result.current.snapshot?.html).toBe("Fresh"));
});
