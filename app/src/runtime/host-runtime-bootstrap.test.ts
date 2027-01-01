import { describe, expect, it, vi } from "vitest";
import { initializeHostRuntime } from "./host-runtime-bootstrap";

type BootstrapStore = Parameters<typeof initializeHostRuntime>[0]["store"];

function createSettings(input: { manageBuiltInDaemon: boolean }) {
  return {
    theme: "auto" as const,
    sendBehavior: "interrupt" as const,
    terminalTheme: "light" as const,
    filePreviewPageButtons: true,
    manageBuiltInDaemon: input.manageBuiltInDaemon,
    releaseChannel: "stable" as const,
  };
}

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function createStore(overrides: Partial<BootstrapStore> = {}): BootstrapStore {
  return {
    getHosts: () => [],
    loadFromStorage: vi.fn(async () => {}),
    bootstrap: vi.fn(async () => {}),
    bootstrapDesktop: vi.fn(async () => ({
      ok: true as const,
      listenAddress: "127.0.0.1:6767",
      serverId: "srv_test",
      hostname: "test",
    })),
    addConnectionFromListenAndWaitForOnline: vi.fn(async () => {}),
    waitForAnyConnectionOnline: vi.fn(() => ({
      promise: Promise.resolve({ serverId: "srv_test" }),
      cancel: vi.fn(),
    })),
    ...overrides,
  };
}

describe("initializeHostRuntime", () => {
  it("starts reading saved hosts without waiting for settings", async () => {
    const store = createStore();
    const settings = createDeferred<ReturnType<typeof createSettings>>();
    const done = initializeHostRuntime({
      shouldManageDesktop: false, loadSettings: () => settings.promise, store,
      setPhase: vi.fn(), setError: vi.fn(), isCancelled: () => false,
    });
    expect(store.loadFromStorage).toHaveBeenCalledOnce();
    settings.resolve(createSettings({ manageBuiltInDaemon: false }));
    await done;
  });

  it("uses effective desktop settings to skip desktop-managed bootstrap when daemon management is disabled", async () => {
    const store = createStore();
    const setPhase = vi.fn();
    const setError = vi.fn();

    const target = await initializeHostRuntime({
      shouldManageDesktop: true,
      loadSettings: async () => createSettings({ manageBuiltInDaemon: false }),
      loadStartupNavigationContext: async () => ({ lastRoute: null, preferredServerId: null }),
      store,
      setPhase,
      setError,
      isCancelled: () => false,
    });

    expect(store.bootstrap).toHaveBeenCalledWith({ manageBuiltInDaemon: false });
    expect(store.bootstrapDesktop).not.toHaveBeenCalled();
    expect(target).toEqual({ serverId: "srv_test" });
    expect(setPhase).toHaveBeenLastCalledWith("online");
    expect(setError).toHaveBeenLastCalledWith(null);
  });

  it("makes Home available on mobile and web while saved hosts are still connecting", async () => {
    const discovery = createDeferred<void>();
    const store = createStore({
      getHosts: () => [{ serverId: "saved" }],
      bootstrap: vi.fn(() => discovery.promise),
    });
    const setPhase = vi.fn();
    const target = await initializeHostRuntime({
      shouldManageDesktop: false,
      loadSettings: async () => createSettings({ manageBuiltInDaemon: false }),
      loadStartupNavigationContext: async () => ({ lastRoute: null, preferredServerId: null }),
      store,
      setPhase,
      setError: vi.fn(),
      isCancelled: () => false,
    });

    discovery.resolve();
    expect(store.loadFromStorage).toHaveBeenCalledOnce();
    expect(store.bootstrap).toHaveBeenCalledOnce();
    expect(store.waitForAnyConnectionOnline).not.toHaveBeenCalled();
    expect(target).toBeNull();
    expect(setPhase).toHaveBeenLastCalledWith("online");
  });

  it("waits for any saved host after non-managed connection setup before setting online", async () => {
    const events: string[] = [];
    const wait = createDeferred<{ serverId: string } | null>();
    const store = createStore({
      bootstrap: vi.fn(async () => {
        events.push("bootstrap");
      }),
      waitForAnyConnectionOnline: vi.fn(() => {
        events.push("wait");
        return {
          promise: wait.promise,
          cancel: vi.fn(),
        };
      }),
    });
    const setPhase = vi.fn((phase: string) => events.push(`phase:${phase}`));

    const initPromise = initializeHostRuntime({
      shouldManageDesktop: true,
      loadSettings: async () => createSettings({ manageBuiltInDaemon: false }),
      loadStartupNavigationContext: async () => {
        events.push("read-navigation-context");
        return { lastRoute: null, preferredServerId: null };
      },
      store,
      setPhase,
      setError: vi.fn(),
      isCancelled: () => false,
    });

    await vi.waitFor(() => {
      expect(events).toEqual(["phase:connecting", "bootstrap", "read-navigation-context", "wait"]);
    });
    expect(setPhase).not.toHaveBeenCalledWith("online");

    wait.resolve({ serverId: "srv_saved" });
    await expect(initPromise).resolves.toEqual({ serverId: "srv_saved" });
    expect(setPhase).toHaveBeenLastCalledWith("online");
  });

  it("passes the last route server id into the shared wait as the preferred host", async () => {
    const store = createStore();

    await initializeHostRuntime({
      shouldManageDesktop: true,
      loadSettings: async () => createSettings({ manageBuiltInDaemon: false }),
      loadStartupNavigationContext: async () => ({
        lastRoute: "/h/srv_workspace/dashboard",
        preferredServerId: "srv_workspace",
      }),
      store,
      setPhase: vi.fn(),
      setError: vi.fn(),
      isCancelled: () => false,
    });

    expect(store.waitForAnyConnectionOnline).toHaveBeenCalledWith({
      preferredServerId: "srv_workspace",
    });
  });

  it("passes a null preference into the shared wait when no last route is persisted", async () => {
    const store = createStore();

    await initializeHostRuntime({
      shouldManageDesktop: true,
      loadSettings: async () => createSettings({ manageBuiltInDaemon: false }),
      loadStartupNavigationContext: async () => ({ lastRoute: null, preferredServerId: null }),
      store,
      setPhase: vi.fn(),
      setError: vi.fn(),
      isCancelled: () => false,
    });

    expect(store.waitForAnyConnectionOnline).toHaveBeenCalledWith({ preferredServerId: null });
  });

  it("uses desktop daemon startup only as the managed connection producer before the shared wait", async () => {
    const events: string[] = [];
    const store = createStore({
      bootstrapDesktop: vi.fn(async () => {
        events.push("bootstrap-desktop");
        return {
          ok: true as const,
          listenAddress: "127.0.0.1:6767",
          serverId: "srv_desktop",
          hostname: "desktop",
        };
      }),
      addConnectionFromListenAndWaitForOnline: vi.fn(async () => {
        events.push("add-connection");
      }),
      waitForAnyConnectionOnline: vi.fn(() => {
        events.push("wait");
        return {
          promise: Promise.resolve({ serverId: "srv_desktop" }),
          cancel: vi.fn(),
        };
      }),
    });
    const setPhase = vi.fn((phase: string) => events.push(`phase:${phase}`));

    const target = await initializeHostRuntime({
      shouldManageDesktop: true,
      loadSettings: async () => createSettings({ manageBuiltInDaemon: true }),
      loadStartupNavigationContext: async () => {
        events.push("read-navigation-context");
        return { lastRoute: null, preferredServerId: null };
      },
      store,
      setPhase,
      setError: vi.fn(),
      isCancelled: () => false,
    });

    expect(target).toEqual({ serverId: "srv_desktop" });
    expect(events).toEqual([
      "phase:starting-daemon",
      "bootstrap-desktop",
      "phase:connecting",
      "add-connection",
      "read-navigation-context",
      "wait",
      "phase:online",
    ]);
    expect(store.bootstrap).not.toHaveBeenCalled();
  });

  it("returns null without waiting when there are no saved hosts", async () => {
    const store = createStore({
      waitForAnyConnectionOnline: vi.fn(() => ({
        promise: Promise.resolve(null),
        cancel: vi.fn(),
      })),
    });

    const target = await initializeHostRuntime({
      shouldManageDesktop: true,
      loadSettings: async () => createSettings({ manageBuiltInDaemon: false }),
      loadStartupNavigationContext: async () => ({ lastRoute: null, preferredServerId: null }),
      store,
      setPhase: vi.fn(),
      setError: vi.fn(),
      isCancelled: () => false,
    });

    expect(target).toBeNull();
    expect(store.waitForAnyConnectionOnline).toHaveBeenCalledWith({ preferredServerId: null });
  });

  it("cancels the shared wait while initialization is still pending", async () => {
    const abortController = new AbortController();
    const wait = createDeferred<{ serverId: string } | null>();
    const cancel = vi.fn();
    const store = createStore({
      waitForAnyConnectionOnline: vi.fn(() => ({
        promise: wait.promise,
        cancel,
      })),
    });
    const setPhase = vi.fn();

    const initPromise = initializeHostRuntime({
      shouldManageDesktop: true,
      loadSettings: async () => createSettings({ manageBuiltInDaemon: false }),
      loadStartupNavigationContext: async () => ({ lastRoute: null, preferredServerId: null }),
      store,
      setPhase,
      setError: vi.fn(),
      isCancelled: () => true,
      signal: abortController.signal,
    });

    await vi.waitFor(() => {
      expect(store.waitForAnyConnectionOnline).toHaveBeenCalled();
    });
    abortController.abort();

    await expect(initPromise).resolves.toBeNull();
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(setPhase).not.toHaveBeenCalledWith("online");
  });
});
