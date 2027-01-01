import { z } from "zod";
import {
  TmuxCursorSchema,
  TmuxAssistRequestSchema as AssistRequest,
  TmuxAssistResponseSchema as AssistResponse,
} from "../../generated/protocol-schemas.js";

export const TmuxAssistRequestSchema = AssistRequest.extend({ type: z.literal("tmux/assist") });
export const TmuxAssistResponseSchema = AssistResponse.extend({ type: z.literal("tmux/assist/response") });

export const TmuxPaneInfoSchema = z.object({
  sessionName: z.string(),
  windowName: z.string(),
  paneId: z.string(),
  paneIndex: z.number().int(),
  panePid: z.number().int(),
  currentCmd: z.string(),
  workingDir: z.string(),
  title: z.string().optional(),
  lastContentChange: z.number().int().optional(),
  lastContentChangeHHMM: z.string().optional(),
  lastContentChangeAgo: z.string().optional(),
});

export const TmuxAgentInfoSchema = z.object({
  sessionName: z.string(),
  windowName: z.string(),
  paneId: z.string(),
  paneIndex: z.number().int(),
  panePid: z.number().int(),
  agentName: z.string(),
  currentCmd: z.string(),
  workingDir: z.string(),
  status: z.string().optional(),
  activity: z.string().optional(),
  launchCmd: z.string().optional(),
  lastContentChange: z.number().int().optional(),
  lastContentChangeHHMM: z.string().optional(),
  lastContentChangeAgo: z.string().optional(),
});

export const AgentCommandEntrySchema = z.object({
  agentName: z.string(),
  launchCmd: z.string(),
  lastSeen: z.string(),
});

export const TmuxInputEntrySchema = z.object({
  text: z.string(),
  count: z.number().int(),
  lastUsed: z.string(),
});

export const TmuxListAgentsRequestSchema = z.object({
  type: z.literal("tmux/list_agents"),
  requestId: z.string(),
});

export const TmuxListAgentsResponseSchema = z.object({
  type: z.literal("tmux/list_agents/response"),
  payload: z.object({
    requestId: z.string(),
    agents: z.array(TmuxAgentInfoSchema).nullish().default([]),
    otherPanes: z.array(TmuxPaneInfoSchema).nullish().default([]),
    commandHistory: z.array(AgentCommandEntrySchema).nullish().default([]),
    inputHistory: z.array(TmuxInputEntrySchema).nullish().default([]),
    error: z.string().nullable(),
  }),
});

export const TmuxCapturePaneRequestSchema = z.object({
  type: z.literal("tmux/capture_pane"),
  panePid: z.number().int().positive().optional(),
  sessionName: z.string().optional(),
  paneId: z.string(),
  startLine: z.number().int().optional(),
  stream: z.boolean().optional(),
  lastContentHash: z.string().optional(),
  cols: z.number().int().optional(),
  requestId: z.string(),
});

export const TmuxCapturePaneResponseSchema = z.object({
  type: z.literal("tmux/capture_pane/response"),
  payload: z.object({
    requestId: z.string(),
    content: z.string(),
    changed: z.boolean().optional(),
    streaming: z.boolean().optional(),
    contentHash: z.string().optional(),
    pane: TmuxPaneInfoSchema.optional(),
    delta: z.object({
      base: z.string(), drop: z.number().int().nonnegative(), keep: z.number().int().nonnegative(),
      rows: z.array(z.string()), tail: z.number().int().nonnegative(),
    }).optional(),
    paneCols: z.number().int().optional(),
    cursor: TmuxCursorSchema.optional(),
    piPaging: z.boolean().optional(),
    error: z.string().nullable(),
  }),
});

export const TmuxSendInputRequestSchema = z.object({
  type: z.literal("tmux/send_input"),
  paneId: z.string(),
  panePid: z.number().int().positive(),
  sessionName: z.string(),
  mode: z.enum(["text", "key", "raw", "paste"]),
  expectedProgram: z.string().optional(),
  keys: z.string(),
  sendEnter: z.boolean(),
  requestId: z.string(),
});

export const TmuxSendKeysRequestSchema = z.object({
  type: z.literal("tmux/send_keys"),
  paneId: z.string(),
  keys: z.string(),
  sendEnter: z.boolean().optional(),
  requestId: z.string(),
});

export const TmuxSendKeysResponseSchema = z.object({
  type: z.literal("tmux/send_keys/response"),
  payload: z.object({
    requestId: z.string(),
    error: z.string().nullable(),
  }),
});

export const TmuxStatusLineRequestSchema = z.object({
  type: z.literal("tmux/status_line"),
  sessionId: z.string(),
  sessions: z.array(z.string()).max(64).optional(),
  requestId: z.string(),
});

export const TmuxStatusLineResponseSchema = z.object({
  type: z.literal("tmux/status_line/response"),
  payload: z.object({
    requestId: z.string(),
    statusLeft: z.string(),
    statusCenter: z.string(),
    statusRight: z.string(),
    rightBySession: z.record(z.string(), z.string()).optional(),
    error: z.string().nullable(),
  }),
});

export const TmuxNewSessionRequestSchema = z.object({
  type: z.literal("tmux/new_session"),
  name: z.string(),
  workingDir: z.string().optional(),
  command: z.string().optional(),
  requestId: z.string(),
});

export const TmuxNewSessionResponseSchema = z.object({
  type: z.literal("tmux/new_session/response"),
  payload: z.object({
    requestId: z.string(),
    sessionName: z.string(),
    error: z.string().nullable(),
  }),
});

export const TmuxKillSessionRequestSchema = z.object({
  type: z.literal("tmux/kill_session"),
  sessionName: z.string(),
  requestId: z.string(),
});

export const TmuxKillSessionResponseSchema = z.object({
  type: z.literal("tmux/kill_session/response"),
  payload: z.object({
    requestId: z.string(),
    error: z.string().nullable(),
  }),
});

export const TmuxDeleteCommandHistoryRequestSchema = z.object({
  type: z.literal("tmux/delete_command_history"),
  launchCmd: z.string(),
  requestId: z.string(),
});

export const TmuxDeleteCommandHistoryResponseSchema = z.object({
  type: z.literal("tmux/delete_command_history/response"),
  payload: z.object({
    requestId: z.string(),
    error: z.string().nullable(),
  }),
});

export const TmuxPaneChangedNotificationSchema = z.object({
  type: z.literal("tmux/pane_changed"),
  payload: z.object({
    paneIds: z.array(z.string()),
    assistantStatus: z.string().optional(),
  }),
});
