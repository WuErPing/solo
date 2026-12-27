import { z } from "zod";
import {
  IdeasRequestSchema as Request,
  IdeasResponseSchema as Response,
  type IdeaPlan,
} from "../../generated/protocol-schemas.js";

export type { TaskSummary, Idea, IdeaPlan, IdeaTask, IdeaRun } from "../../generated/protocol-schemas.js";

type Reference = { id: string; version: number };
type Draft = { title: string; prompt: string };

export type IdeasAction =
  | { action: "list" | "overview" }
  | ({ action: "create"; id: string } & Draft)
  | ({ action: "edit" } & Reference & Draft)
  | ({ action: "enqueue"; id: string; plan: IdeaPlan } & Draft)
  | ({ action: "schedule" | "plan"; plan: IdeaPlan } & Reference)
  | ({ action: "pause" | "resume" | "stop" | "delete" | "cancel" } & Reference);

export const IdeasRequestSchema = Request.extend({
  type: z.literal("ideas/request"),
  action: z.enum(["overview", "enqueue", "plan", "stop", "list", "create", "edit", "schedule", "pause", "resume", "delete", "cancel"]),
});

export const IdeasResponseSchema = Response.extend({ type: z.literal("ideas/response") });
