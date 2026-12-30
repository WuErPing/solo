/**
 * @vitest-environment jsdom
 */
import React from "react";
import { act } from "@testing-library/react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { newAgentActionMock } = vi.hoisted(() => ({
  newAgentActionMock: vi.fn(),
}));

vi.mock("expo-router", () => ({
  router: { navigate: vi.fn(), push: vi.fn() },
  usePathname: () => "/h/srv/workspace/workspace-1",
}));

vi.mock("@/constants/layout", () => ({
  getIsElectronRuntime: () => true,
  getIsElectronRuntimeMac: () => true,
}));

vi.mock("@/hooks/use-active-server-id", () => ({
  useActiveServerId: () => "srv",
}));

vi.mock("@/hooks/use-aggregated-agents", () => ({
  useAggregatedAgents: () => ({ agents: [] }),
}));

vi.mock("@/hooks/use-keyboard-shortcut-overrides", () => ({
  useKeyboardShortcutOverrides: () => ({ overrides: {} }),
}));

vi.mock("@/hooks/use-new-agent-action", () => ({
  useNewAgentAction: () => newAgentActionMock,
}));

vi.mock("@/hooks/use-open-project-picker", () => ({
  useOpenProjectPicker: () => vi.fn(),
}));

vi.mock("@/utils/command-center-focus-restore", () => ({
  clearCommandCenterFocusRestoreElement: vi.fn(),
  takeCommandCenterFocusRestoreElement: () => null,
}));

vi.mock("@/utils/web-focus", () => ({
  focusWithRetries: () => () => {},
}));

import { useKeyboardShortcutsStore } from "@/stores/keyboard-shortcuts-store";
import { router } from "expo-router";
import { useTmuxAgentStore } from "@/stores/tmux-agent-store";
vi.mock("@/hooks/use-tmux-agents", () => ({
  useAggregatedTmuxAgents: () => ({
    agents: [],
    otherPanes: [
      {
        serverId: "host2",
        serverLabel: "Second host",
        sessionName: "design",
        paneId: "%4",
        windowName: "main",
        currentCmd: "bash",
        workingDir: "/tmp",
      },
    ],
  }),
}));
vi.mock("@/runtime/host-runtime", () => ({ useHosts: () => [] }));
import { useCommandCenter, type CommandCenterItem } from "./use-command-center";

function Probe({ onResult }: { onResult: (result: ReturnType<typeof useCommandCenter>) => void }) {
  onResult(useCommandCenter());
  return null;
}

describe("useCommandCenter", () => {
  let root: Root | null = null;
  let container: HTMLElement | null = null;
  let result: ReturnType<typeof useCommandCenter> | null = null;

  beforeEach(() => {
    newAgentActionMock.mockReset();
    newAgentActionMock.mockResolvedValue(undefined);
    useKeyboardShortcutsStore.setState({ commandCenterOpen: true });
    result = null;
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    if (root) {
      act(() => root?.unmount());
    }
    useKeyboardShortcutsStore.setState({ commandCenterOpen: false });
    root = null;
    container?.remove();
    container = null;
  });

  it("switches tmux targets with Enter and ignores composition", async () => {
    await act(async () => {
      root?.render(<Probe onResult={(next) => (result = next)} />);
    });
    act(() => result?.setQuery("design"));
    expect(result?.items).toHaveLength(1);
    const enter = (isComposing: boolean) =>
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing }));
    act(() => {
      enter(true);
    });
    expect(router.push).not.toHaveBeenCalled();
    act(() => {
      enter(false);
    });
    expect(router.push).toHaveBeenCalledWith("/tmux-pane-xterm");
    expect(useTmuxAgentStore.getState().selectedAgent?.serverId).toBe("host2");
  });

  it("starts a new agent from the New agent command", async () => {
    await act(async () => {
      root?.render(<Probe onResult={(nextResult) => (result = nextResult)} />);
    });

    const newAgentItem = result?.items.find(
      (item): item is Extract<CommandCenterItem, { kind: "action" }> =>
        item.kind === "action" && item.action.id === "new-agent",
    );
    expect(newAgentItem?.action.title).toBe("New agent");

    await act(async () => {
      if (newAgentItem) result?.handleSelectItem(newAgentItem);
    });

    expect(newAgentActionMock).toHaveBeenCalledTimes(1);
  });
});
