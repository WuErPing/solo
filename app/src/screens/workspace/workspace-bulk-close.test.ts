import { describe, expect, it, vi } from "vitest";
import {
  buildBulkCloseConfirmationMessage,
  classifyBulkClosableTabs,
  closeBulkWorkspaceTabs,
} from "@/screens/workspace/workspace-bulk-close";
import type { WorkspaceTabDescriptor } from "@/screens/workspace/workspace-tabs-types";

function makeAgentTab(id: string): WorkspaceTabDescriptor {
  return {
    key: `agent_${id}`,
    tabId: `agent_${id}`,
    kind: "agent",
    target: { kind: "agent", agentId: id },
  };
}

function makeTerminalTab(id: string): WorkspaceTabDescriptor {
  return {
    key: `terminal_${id}`,
    tabId: `terminal_${id}`,
    kind: "terminal",
    target: { kind: "terminal", terminalId: id },
  };
}

function makeFileTab(path: string): WorkspaceTabDescriptor {
  return {
    key: `file_${path}`,
    tabId: `file_${path}`,
    kind: "file",
    target: { kind: "file", path },
  };
}

describe("workspace bulk close helpers", () => {
  it("classifies agent, terminal, and passive tabs for shared bulk close handling", () => {
    const groups = classifyBulkClosableTabs([
      makeAgentTab("a1"),
      makeTerminalTab("t1"),
      makeFileTab("/repo/README.md"),
    ]);

    expect(groups).toEqual({
      agentTabs: [{ tabId: "agent_a1", agentId: "a1" }],
      terminalTabs: [{ tabId: "terminal_t1", terminalId: "t1" }],
      otherTabs: [{ tabId: "file_/repo/README.md" }],
    });
  });

  it("describes mixed destructive bulk close operations in the confirmation copy", () => {
    const message = buildBulkCloseConfirmationMessage(
      classifyBulkClosableTabs([
        makeAgentTab("a1"),
        makeAgentTab("a2"),
        makeTerminalTab("t1"),
        makeFileTab("/repo/README.md"),
      ]),
    );

    expect(message).toBe(
      "This will archive 2 agent(s), close 1 terminal(s), and close 1 tab(s). Any running process in a closed terminal will be stopped immediately.",
    );
  });

  it("keeps terminal-only confirmations explicit about stopping running processes", () => {
    const message = buildBulkCloseConfirmationMessage(
      classifyBulkClosableTabs([makeTerminalTab("t1")]),
    );

    expect(message).toBe(
      "This will close 1 terminal(s). Any running process in a closed terminal will be stopped immediately.",
    );
  });

  it("keeps unconfirmed sessions visible and closes only acknowledged or local tabs", async () => {
    const groups = classifyBulkClosableTabs([
      makeAgentTab("a1"), makeTerminalTab("t1"), makeTerminalTab("t2"), makeFileTab("/repo/README.md"),
    ]);
    const acknowledgement = Promise.withResolvers<void>();
    const archive = vi.fn(() => acknowledgement.promise);
    const closeTerminal = vi.fn(async (id: string) => {
      if (id === "t2") throw new Error("offline");
    });
    const cleanup = vi.fn();
    const warn = vi.fn();
    const closing = closeBulkWorkspaceTabs({
      groups, archive, closeTerminal,
      closeTab: async (_, action) => action(),
      closeWorkspaceTabWithCleanup: cleanup,
      logLabel: "all", warn,
    });
    expect(cleanup).not.toHaveBeenCalledWith(expect.objectContaining({ tabId: "agent_a1" }));
    acknowledgement.resolve();
    await closing;
    expect(archive).toHaveBeenCalledWith("a1");
    expect(closeTerminal).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(cleanup.mock.calls.map(([item]) => item.tabId).sort()).toEqual([
      "agent_a1", "file_/repo/README.md", "terminal_t1",
    ]);
  });

  it("retains the original agent tab if the host rejects the archive", async () => {
    const cleanup = vi.fn();
    const warn = vi.fn();
    await closeBulkWorkspaceTabs({
      groups: classifyBulkClosableTabs([makeAgentTab("a1")]),
      archive: async () => { throw new Error("cannot connect"); },
      closeTerminal: vi.fn(),
      closeTab: async (_, action) => action(),
      closeWorkspaceTabWithCleanup: cleanup,
      logLabel: "others", warn,
    });
    expect(warn).toHaveBeenCalledOnce();
    expect(cleanup).not.toHaveBeenCalled();
  });
});
