// agent-contract/wire (neutral): the one dispatch route's request and success body. Every other answer
// of the route is result/http's ErrorBody.
import { z } from "zod";
import type { Settled } from "./backend.ts";
import { type AgentCommand, AgentCommandSchema, absentUndefined, JsonSchema } from "./schemas.ts";
import { DeliverySchema, RefusalSchema } from "./sets.ts";

/** One command for the session `key`. `tabId` names the tab that sent it, for the app's per-turn input. */
export interface DispatchRequest {
  key: string;
  command: AgentCommand;
  tabId?: string;
}
export const DispatchRequestSchema: z.ZodType<DispatchRequest> = absentUndefined(
  z.object({
    key: z.string().min(1),
    command: AgentCommandSchema,
    tabId: z.string().min(1).exactOptional(),
  }),
);

/** The body of a 200 answer: how the command settled. */
export const SettledSchema: z.ZodType<Settled> = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("ok"),
    delivery: DeliverySchema.exactOptional(),
    data: JsonSchema.exactOptional(),
  }),
  z.object({
    status: z.literal("refused"),
    reason: RefusalSchema,
    message: z.string().exactOptional(),
  }),
  z.object({ status: z.literal("error"), message: z.string() }),
]);
