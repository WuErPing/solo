import { z } from "zod";
import {
  AgentCenterRequestSchema as Request,
  AgentCenterResponseSchema as Response,
} from "../../generated/protocol-schemas.js";

export type { AgentInstance } from "../../generated/protocol-schemas.js";

export const AgentCenterRequestSchema = Request.extend({
  type: z.literal("agent_center_request"),
  action: z.enum(["list", "resume", "terminal"]),
});

export const AgentCenterResponseSchema = Response.extend({ type: z.literal("agent_center_response") });
