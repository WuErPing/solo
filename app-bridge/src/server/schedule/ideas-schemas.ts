import { z } from "zod";
import {
  IdeasRequestSchema as Request,
  IdeasResponseSchema as Response,
  type IdeaPlan,
} from "../../generated/protocol-schemas.js";

export type { SchedulerSnapshot, TaskHistoryEntry, TaskActivity, TaskSummary, Idea, IdeaPlan, IdeaTask, IdeaRun } from "../../generated/protocol-schemas.js";

type Reference = { id: string; version: number };
type Draft = { title: string; prompt: string };

export type IdeasAction =
  | { action: "list" | "overview" | "home"; watchHome?: boolean }
  | { action: "dispatch"; mode: "active" | "draining" | "paused" }
  | { action: "preflight"; id?: string; source?: string; plan?: IdeaPlan }
  | { action: "runNow" | "retrySafe"; source: string; id: string; expected: string }
  | { action: "workflow"; id: string; expected?: string }
  | { action: "history"; source: string; id: string; before?: number }
  | ({ action: "create"; id: string } & Draft)
  | ({ action: "edit" } & Reference & Draft)
  | ({ action: "enqueue"; id: string; plan: IdeaPlan } & Draft)
  | ({ action: "schedule" | "plan"; plan: IdeaPlan } & Reference)
  | ({ action: "pause" | "resume" | "stop" | "delete" | "cancel" } & Reference);

export const HomeChangedSchema = z.object({ type: z.literal("tasks/home_changed"), payload: z.object({}) });

export const IdeasRequestSchema = Request.extend({
  type: z.literal("ideas/request"),
  action: z.enum(["dispatch", "preflight", "runNow", "retrySafe", "workflow", "overview", "home", "history", "enqueue", "plan", "stop", "list", "create", "edit", "schedule", "pause", "resume", "delete", "cancel"]),
});

export const IdeasResponseSchema = Response.extend({ type: z.literal("ideas/response") });
