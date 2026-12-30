// agent-contract/messages (neutral): the model-call and tool-server seams a backend without an engine
// uses. MessagesClient streams one model step, ModelStepMeter reserves and charges it, McpClientFactory
// connects the stdio and http servers of a StartSpec. Names stay provider-neutral; provider fields travel
// as Json.
import type { Json } from "@keel-kit/base";
import { defineFailures, type FailureOf, type Failures, type Result } from "@keel-kit/result";
import { z } from "zod";
import type { McpServerSpec } from "./backend.ts";
import { JsonRecordSchema, JsonSchema, type Part, type Usage, UsageSchema } from "./schemas.ts";

// ---- MessagesClient -------------------------------------------------------------------------------------

/** User content in Messages request form. */
export type MessageContentBlock =
  | Extract<Part, { type: "text" }>
  | {
      type: "image";
      source: {
        type: "base64";
        media_type: Extract<Part, { type: "image" }>["mediaType"];
        data: string;
      };
    };

export function messageContent(parts: readonly Part[]): MessageContentBlock[] {
  return parts.map((p) =>
    p.type === "text"
      ? { type: "text", text: p.text }
      : { type: "image", source: { type: "base64", media_type: p.mediaType, data: p.data } },
  );
}

/** One tool the model may call. `inputSchema` is a JSON Schema. */
export interface MessagesTool {
  name: string;
  description: string;
  inputSchema: Json;
}
export const MessagesToolSchema: z.ZodType<MessagesTool> = z.object({
  name: z.string().min(1),
  description: z.string(),
  inputSchema: JsonSchema,
});

/** How the model picks tools: as it likes, some tool, one named tool, or none. */
export type MessagesToolChoice =
  | { type: "auto" }
  | { type: "any" }
  | { type: "tool"; name: string }
  | { type: "none" };
export const MessagesToolChoiceSchema: z.ZodType<MessagesToolChoice> = z.discriminatedUnion(
  "type",
  [
    z.object({ type: z.literal("auto") }),
    z.object({ type: z.literal("any") }),
    z.object({ type: z.literal("tool"), name: z.string().min(1) }),
    z.object({ type: z.literal("none") }),
  ],
);

/**
 * One model step. `messages` are the provider's message params, verbatim and never redacted, so a
 * conversation store can rebuild the request byte for byte.
 */
export interface MessagesRequest {
  model: string;
  system?: string;
  messages: readonly Json[];
  tools?: readonly MessagesTool[];
  toolChoice?: MessagesToolChoice;
  maxTokens: number;
}
export const MessagesRequestSchema: z.ZodType<MessagesRequest> = z.object({
  model: z.string().min(1),
  system: z.string().exactOptional(),
  messages: z.array(JsonSchema),
  tools: z.array(MessagesToolSchema).exactOptional(),
  toolChoice: MessagesToolChoiceSchema.exactOptional(),
  maxTokens: z.number().int().positive(),
});

/**
 * Why a model step failed. `invalid` carries the HTTP status of a refused request (400, 404, 413, ...);
 * `aborted` means the caller's signal fired.
 */
export const MessagesFailures: Failures<{
  rate_limited: { retryAfterMs?: number };
  overloaded: { retryAfterMs?: number };
  auth: {};
  invalid: { status: number };
  network: {};
  aborted: {};
}> = defineFailures({
  rate_limited: z.object({ retryAfterMs: z.number().int().nonnegative().exactOptional() }),
  overloaded: z.object({ retryAfterMs: z.number().int().nonnegative().exactOptional() }),
  auth: z.object({}),
  invalid: z.object({ status: z.number().int() }),
  network: z.object({}),
  aborted: z.object({}),
});
export type MessagesFailure = FailureOf<typeof MessagesFailures>;
/** The serialisable failure an error chunk carries: kind, message and payload, never a cause. */
export type MessagesWireFailure = ReturnType<typeof MessagesFailures.toWire>;

/**
 * One chunk of a streamed step. A successful stream is `message_start`, then text deltas and tool uses in
 * content order, then `done`; a failed one ends with `error`. `index` is the content block's position.
 * `done.message` is the complete assistant message in the provider's form, kept verbatim for the store.
 */
export type MessagesChunk =
  | { type: "message_start"; model: string; id?: string }
  | { type: "text_delta"; index: number; text: string }
  | { type: "tool_use"; index: number; id: string; name: string; input: Json }
  | { type: "done"; stopReason: string; usage: Usage; message: Json }
  | { type: "error"; error: MessagesWireFailure };
export type MessagesChunkType = MessagesChunk["type"];
const blockIndex = z.number().int().nonnegative();
export const MessagesChunkSchema: z.ZodType<MessagesChunk> = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("message_start"),
    model: z.string().min(1),
    id: z.string().min(1).exactOptional(),
  }),
  z.object({ type: z.literal("text_delta"), index: blockIndex, text: z.string() }),
  z.object({
    type: z.literal("tool_use"),
    index: blockIndex,
    id: z.string().min(1),
    name: z.string().min(1),
    input: JsonSchema,
  }),
  z.object({
    type: z.literal("done"),
    stopReason: z.string().min(1),
    usage: UsageSchema,
    message: JsonSchema,
  }),
  z.object({ type: z.literal("error"), error: MessagesFailures.schema }),
]);

/** A chunk that ends a stream. */
export function isTerminalChunk(
  c: MessagesChunk,
): c is Extract<MessagesChunk, { type: "done" | "error" }> {
  return c.type === "done" || c.type === "error";
}

/**
 * The model-client seam. `stream` never throws, neither when called nor while iterated, and ends after
 * exactly one `done` or `error` chunk with nothing after it. An abort of `signal` ends it with an error
 * chunk of kind `aborted`.
 */
export interface MessagesClient {
  stream(req: MessagesRequest, signal: AbortSignal): AsyncIterable<MessagesChunk>;
}

// ---- ModelStepMeter -------------------------------------------------------------------------------------

/**
 * One model step about to be sent. `step` counts from 1 within the turn. `context` is the turn's context
 * (TurnInput.context), which carries the app's session key; the meter charges the step under
 * `<key>:<turnId>:<step>`.
 */
export interface ModelStep {
  turnId: string;
  step: number;
  context?: Record<string, Json>;
  request: MessagesRequest;
}
export const ModelStepSchema: z.ZodType<ModelStep> = z.object({
  turnId: z.string().min(1),
  step: z.number().int().positive(),
  context: JsonRecordSchema.exactOptional(),
  request: MessagesRequestSchema,
});

/**
 * A meter refuses a step when the budget it charges cannot hold it. This is the one failure that ends a turn with
 * the reason `limit`; a request the provider refuses is a MessagesFailure.
 */
export const StepMeterFailures: Failures<{ refused: {} }> = defineFailures({
  refused: z.object({}),
});
export type StepMeterFailure = FailureOf<typeof StepMeterFailures>;

/**
 * The step-meter seam: reserve before each model step, charge after it. A refusal ends the turn
 * failed with the reason `limit`, and nothing is sent. `afterResponse` is awaited before any tool of the step runs. Absent usage means the step's cost is
 * unknown (it failed before `done`), and the meter books what it reserved. Neither method rejects;
 * `afterResponse` is idempotent per ticket and ignores an unknown ticket.
 */
export interface ModelStepMeter {
  beforeRequest(step: ModelStep): Promise<Result<{ ticket: string }, StepMeterFailure>>;
  afterResponse(ticket: string, usage?: Usage): Promise<void>;
}

// ---- McpClientFactory -----------------------------------------------------------------------------------

/** The MCP servers a factory connects to; in-process tools never go through one. */
export type McpRemoteServerSpec = Exclude<McpServerSpec, { transport: "inproc" }>;

/** One tool a server lists. `inputSchema` is a JSON Schema. */
export interface McpToolInfo {
  name: string;
  description?: string;
  inputSchema: Json;
}
export const McpToolInfoSchema: z.ZodType<McpToolInfo> = z.object({
  name: z.string().min(1),
  description: z.string().exactOptional(),
  inputSchema: JsonSchema,
});

/** A tool's answer. `content` is the MCP content array; `isError` reports a failed call to the model. */
export interface McpCallResult {
  content: Json;
  isError: boolean;
}
export const McpCallResultSchema: z.ZodType<McpCallResult> = z.object({
  content: JsonSchema,
  isError: z.boolean(),
});

/**
 * Why an MCP operation failed: the server could not be reached or started, it broke the protocol (an
 * unknown tool included), the caller's signal fired, the connection was closed, or it did not answer in time.
 */
export const McpFailures: Failures<{
  connect_failed: {};
  protocol: {};
  aborted: {};
  closed: {};
  timeout: {};
}> = defineFailures({
  connect_failed: z.object({}),
  protocol: z.object({}),
  aborted: z.object({}),
  closed: z.object({}),
  timeout: z.object({}),
});
export type McpFailure = FailureOf<typeof McpFailures>;

/**
 * One open connection. Nothing rejects. close is idempotent; by the time it resolves every call in flight
 * has settled `closed` (or `aborted`), and every later call returns `closed`.
 */
export interface McpConnection {
  listTools(signal: AbortSignal): Promise<Result<readonly McpToolInfo[], McpFailure>>;
  callTool(
    name: string,
    input: Json,
    signal: AbortSignal,
  ): Promise<Result<McpCallResult, McpFailure>>;
  close(): Promise<void>;
}

/** The tool-server seam. `name` is the server's key in StartSpec.mcp.strict. A failed connect is a value. */
export interface McpClientFactory {
  connect(
    name: string,
    spec: McpRemoteServerSpec,
    signal: AbortSignal,
  ): Promise<Result<McpConnection, McpFailure>>;
}
