import { describe, expect, it } from "vitest";
import { WorkspaceDescriptorSchema } from "../generated/protocol-schemas.js";
import { AgentTimelineItemPayloadSchema } from "./messages-agent.js";
import {
  AgentTimelineEntryPayloadSchema,
  WorkspaceDescriptorSchemaWithDefault,
  FetchWorkspacesResponseMessageSchema,
} from "./messages.js";

describe("Generated WorkspaceDescriptorSchema", () => {
  it("parses a minimal wire payload matching Go WorkspaceDescriptor", () => {
    const wire = {
      id: "ws-1",
      projectId: "proj-1",
      projectDisplayName: "My Project",
      projectRootPath: "/repo",
      projectKind: "git",
      workspaceKind: "local_checkout",
      name: "main",
      status: "running",
      activityAt: null,
    };
    const result = WorkspaceDescriptorSchema.parse(wire);
    expect(result.id).toBe("ws-1");
    expect(result.workspaceDirectory).toBeUndefined();
    expect(result.scripts).toBeUndefined();
  });

  it("accepts optional workspaceDirectory", () => {
    const wire = {
      id: "ws-1",
      projectId: "proj-1",
      projectDisplayName: "My Project",
      projectRootPath: "/repo",
      workspaceDirectory: "/repo/sub",
      projectKind: "git",
      workspaceKind: "worktree",
      name: "feat-branch",
      status: "running",
      activityAt: null,
    };
    const result = WorkspaceDescriptorSchema.parse(wire);
    expect(result.workspaceDirectory).toBe("/repo/sub");
  });

  it("accepts any string for projectKind, workspaceKind, status", () => {
    const wire = {
      id: "ws-1",
      projectId: "proj-1",
      projectDisplayName: "My Project",
      projectRootPath: "/repo",
      projectKind: "some_future_kind",
      workspaceKind: "some_future_workspace",
      name: "main",
      status: "some_future_status",
      activityAt: null,
    };
    // z.string() accepts any string — no enum rejection
    expect(() => WorkspaceDescriptorSchema.parse(wire)).not.toThrow();
  });
});

describe("WorkspaceDescriptorSchemaWithDefault", () => {
  it("defaults workspaceDirectory to projectRootPath when absent", () => {
    const wire = {
      id: "ws-1",
      projectId: "proj-1",
      projectDisplayName: "My Project",
      projectRootPath: "/repo",
      projectKind: "git",
      workspaceKind: "local_checkout",
      name: "main",
      status: "running",
      activityAt: null,
    };
    const result = WorkspaceDescriptorSchemaWithDefault.parse(wire);
    expect(result.workspaceDirectory).toBe("/repo");
  });

  it("preserves explicit workspaceDirectory when present", () => {
    const wire = {
      id: "ws-1",
      projectId: "proj-1",
      projectDisplayName: "My Project",
      projectRootPath: "/repo",
      workspaceDirectory: "/repo/sub",
      projectKind: "git",
      workspaceKind: "worktree",
      name: "feat-branch",
      status: "running",
      activityAt: null,
    };
    const result = WorkspaceDescriptorSchemaWithDefault.parse(wire);
    expect(result.workspaceDirectory).toBe("/repo/sub");
  });

  it("accepts arbitrary strings for enum-like fields", () => {
    const wire = {
      id: "ws-1",
      projectId: "proj-1",
      projectDisplayName: "My Project",
      projectRootPath: "/repo",
      projectKind: "unknown_kind",
      workspaceKind: "unknown_workspace",
      name: "main",
      status: "unknown_status",
      activityAt: null,
    };
    expect(() => WorkspaceDescriptorSchemaWithDefault.parse(wire)).not.toThrow();
  });
});

describe("Message schemas with generated descriptor", () => {
  it("FetchWorkspacesResponseMessageSchema parses entries", () => {
    const message = {
      type: "fetch_workspaces_response",
      payload: {
        requestId: "req-1",
        entries: [
          {
            id: "ws-1",
            projectId: "proj-1",
            projectDisplayName: "My Project",
            projectRootPath: "/repo",
            projectKind: "git",
            workspaceKind: "local_checkout",
            name: "main",
            status: "done",
            activityAt: null,
            scripts: [
              {
                scriptName: "web",
                hostname: "localhost",
                port: 3000,
                lifecycle: "running",
                health: "healthy",
              },
            ],
          },
        ],
        pageInfo: { nextCursor: null, prevCursor: null, hasMore: false },
      },
    };
    expect(() =>
      FetchWorkspacesResponseMessageSchema.parse(message),
    ).not.toThrow();
  });

  it("FetchWorkspacesResponseMessageSchema applies workspaceDirectory default", () => {
    const message = {
      type: "fetch_workspaces_response",
      payload: {
        requestId: "req-1",
        entries: [
          {
            id: "ws-1",
            projectId: "proj-1",
            projectDisplayName: "My Project",
            projectRootPath: "/repo",
            projectKind: "git",
            workspaceKind: "local_checkout",
            name: "main",
            status: "done",
            activityAt: null,
          },
        ],
        pageInfo: { nextCursor: null, prevCursor: null, hasMore: false },
      },
    };
    const result = FetchWorkspacesResponseMessageSchema.parse(message);
    expect(result.payload.entries[0].workspaceDirectory).toBe("/repo");
  });
});

describe("Agent timeline history schemas", () => {
  const tool = { type: "tool_call", callId: "item_1", name: "command_execution", status: "completed" };

  it("recovers shell details in history from older Codex hosts", () => {
    const detail = {
      type: "codex_tool_call",
      input: { type: "command_execution", command: "echo ok", aggregated_output: "ok\n", exit_code: 0 },
    };
    const entry = AgentTimelineEntryPayloadSchema.parse({
      provider: "codex",
      item: { ...tool, detail },
      timestamp: "2026-11-03T17:00:00Z",
      seqStart: 1,
      seqEnd: 1,
      sourceSeqRanges: [{ startSeq: 1, endSeq: 1 }],
      collapsed: [],
    });
    expect(entry.item).toMatchObject({
      detail: { type: "shell", command: "echo ok", output: "ok\n", exitCode: 0 },
    });
  });

  it.each(["codex_tool_call", "future_tool"])("keeps input and output for %s", (type) => {
    const input = { type: "file_change", changes: [] };
    const item = AgentTimelineItemPayloadSchema.parse({
      ...tool, name: "file_change", detail: { type, input, output: "done" },
    });
    expect(item).toMatchObject({ detail: { type: "unknown", input, output: "done" } });
  });

  it.each([{}, { type: "shell" }])("still rejects malformed details %j", (detail) => {
    expect(AgentTimelineItemPayloadSchema.safeParse({ ...tool, detail }).success).toBe(false);
  });

  it("accepts a tool call without detail when Go omits the empty field", () => {
    const entry = {
      provider: "kimi",
      item: {
        type: "tool_call",
        callId: "call-without-detail",
        name: "run_command",
        status: "running",
      },
      timestamp: "2026-11-03T17:00:00Z",
      seqStart: 21,
      seqEnd: 21,
      sourceSeqRanges: [{ startSeq: 21, endSeq: 21 }],
      collapsed: [],
    };

    expect(() => AgentTimelineEntryPayloadSchema.parse(entry)).not.toThrow();
  });

  it("accepts a tool call without a name when Go omits the empty field", () => {
    const entry = {
      provider: "kimi",
      item: {
        type: "tool_call",
        callId: "call-without-name",
        status: "running",
      },
      timestamp: "2026-11-03T17:00:00Z",
      seqStart: 22,
      seqEnd: 22,
      sourceSeqRanges: [{ startSeq: 22, endSeq: 22 }],
      collapsed: [],
    };

    expect(() => AgentTimelineEntryPayloadSchema.parse(entry)).not.toThrow();
  });

  it("accepts an unknown tool call detail whose input Go omitted as empty", () => {
    const entry = {
      provider: "kimi",
      item: {
        type: "tool_call",
        callId: "tool_pP8OHkS0ZPmzoht3d0qB9lyV",
        name: "Shell",
        status: "completed",
        detail: {
          type: "unknown",
          output: { is_error: false, output: "total 248\n", display: [], extras: null },
        },
      },
      timestamp: "2026-11-03T17:02:42Z",
      seqStart: 2,
      seqEnd: 2,
      sourceSeqRanges: [{ startSeq: 2, endSeq: 2 }],
      collapsed: [],
    };

    expect(() => AgentTimelineEntryPayloadSchema.parse(entry)).not.toThrow();
  });
});
