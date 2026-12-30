// The backend contract: start specs, tool servers, capabilities, outcomes and the session seam.
import type { Clock, IdSource, Json } from "@keel-kit/base";
import type { Logger } from "@keel-kit/log";
import { defineFailures, type FailureOf, type Failures, type Result } from "@keel-kit/result";
import { z } from "zod";
import type { AgentEventBody } from "./events.ts";
import {
  type AgentCommand,
  absentUndefined,
  idRecord,
  JsonSchema,
  type Settings,
  SettingsSchema,
  type ToolCall,
  type ToolsSpec,
  ToolsSpecSchema,
} from "./schemas.ts";
import {
  type CommandOp,
  CommandOpSchema,
  type Delivery,
  type Isolation,
  IsolationSchema,
  type Limit,
  LimitSchema,
  type McpTransport,
  McpTransportSchema,
  type MidTurnSend,
  MidTurnSendSchema,
  type Refusal,
  type RequestKind,
  RequestKindSchema,
  type ToolFamily,
  ToolFamilySchema,
  type TurnInputField,
  TurnInputFieldSchema,
} from "./sets.ts";

/** What an in-process tool sees of its call: the turn's context, where the call belongs and an abort signal. */
export interface InprocToolContext {
  context?: Record<string, Json>;
  /** The turn that runs the tool. Absent where the caller does not know it, as through an MCP server. */
  turnId?: string;
  /** The item of the message that the turn answers. A tool that keeps where its work came from needs both. */
  promptId?: string;
  /**
   * The identity of this call, the same whenever the call is looked at again, also by another process after the
   * host died (see InprocTool.recover). It is unique within its conversation, and a fork carries the calls of
   * the original with it. A tool that keeps it beside what it changed can tell whether that change was made.
   * Absent on a backend without Capabilities.callIds: where the engine does not say which call it makes, and
   * where the tool is served over MCP.
   */
  callId?: string;
  signal: AbortSignal;
}
/**
 * What `recover` sees: the lost call by its callId. `turnId` and `promptId` are those of the lost call where the
 * backend still knows them, `context` is that of the turn that asks, and `signal` ends with that turn.
 */
export interface LostCallContext extends InprocToolContext {
  callId: string;
}
/** What an in-process tool returns. `isError` reports a failed call to the model; it is not a crash. */
export interface InprocToolResult {
  /**
   * A string, any JSON value, or a list of MCP content blocks (`ToolContentBlock`), such as
   * `[{ type: "text", text }]` or an image. `toolContent` turns all of them into blocks, so one tool works on every
   * backend.
   */
  content: Json;
  isError?: boolean;
}
/** A tool written in the app's own process, served to every backend the same way. */
export interface InprocTool {
  /** Letters, digits, `_` and `-` only: an engine may change any other name, and the marks below would be lost. */
  name: string;
  /** What a person reads for it, such as "Send order". The model reads `description`. */
  title?: string;
  description: string;
  /** JSON Schema of the input. */
  inputSchema: Json;
  /** What the tool does. `read` and `search` promise that it changes nothing. */
  family?: ToolFamily;
  /** A step a person should confirm, such as sending, paying or deleting for good. A permission policy reads it. */
  askFirst?: boolean;
  run(input: Json, ctx: InprocToolContext): Promise<InprocToolResult>;
  /**
   * What became of a call whose result was lost because the host died: the result as the tool recorded it, or
   * undefined when the tool does not know. It only looks and must never carry out the call. Keel never runs
   * a call again by itself. Without an answer the assistant is told that the outcome is unknown, so that it can
   * check before it tries again. Asked only by a backend that announces Capabilities.recoversCalls.
   */
  recover?(ctx: LostCallContext): Promise<InprocToolResult | undefined>;
}

/** What the assistant is told about a call whose result was lost and that no tool could account for. */
export const UNKNOWN_OUTCOME =
  "The app stopped before this call reported its result, so its outcome is unknown. It may have taken effect. Check before you do it again.";

/**
 * The result to give the assistant for a call that was lost: what the tool recorded, or an error that says that the
 * outcome is unknown. A tool that is gone, has no `recover` or fails in it does not know. Never rejects and never
 * runs the call. Every backend that closes lost calls uses it.
 */
export async function lostCallResult(
  tool: Pick<InprocTool, "recover"> | undefined,
  ctx: LostCallContext,
): Promise<InprocToolResult> {
  let recorded: InprocToolResult | undefined;
  try {
    recorded = await tool?.recover?.(ctx);
  } catch {
    // A look that failed says nothing about the call.
  }
  return recorded ?? { content: UNKNOWN_OUTCOME, isError: true };
}

/**
 * Whether `call` calls the app's own tool `name`. Engines name such a tool plainly beside its server, or as
 * `mcp__<server>__<name>`. With `server` only the tool of that server counts, without it one of any server.
 */
export function callsTool(call: ToolCall, name: string, server?: string): boolean {
  if (server !== undefined)
    return (
      call.name === `mcp__${server}__${name}` || (call.server === server && call.name === name)
    );
  return call.name === name || (call.name.startsWith("mcp__") && call.name.endsWith(`__${name}`));
}

function isInprocTool(v: unknown): v is InprocTool {
  if (typeof v !== "object" || v === null) return false;
  const name: unknown = Reflect.get(v, "name");
  const title: unknown = Reflect.get(v, "title");
  const description: unknown = Reflect.get(v, "description");
  const family: unknown = Reflect.get(v, "family");
  const askFirst: unknown = Reflect.get(v, "askFirst");
  const recover: unknown = Reflect.get(v, "recover");
  return (
    typeof name === "string" &&
    typeof description === "string" &&
    (title === undefined || (typeof title === "string" && title !== "")) &&
    JsonSchema.safeParse(Reflect.get(v, "inputSchema")).success &&
    (family === undefined || ToolFamilySchema.safeParse(family).success) &&
    (askFirst === undefined || typeof askFirst === "boolean") &&
    typeof Reflect.get(v, "run") === "function" &&
    (recover === undefined || typeof recover === "function")
  );
}
/** Checks the data of an InprocTool and that `run` and `recover` are functions; the tool object passes through unchanged. */
export const InprocToolSchema: z.ZodType<InprocTool> = z
  .custom<InprocTool>(isInprocTool, {
    message: "not an InprocTool: name, description, inputSchema and run are required",
  })
  .superRefine(({ name }, ctx) => {
    if (!/^[\w-]+$/.test(name))
      ctx.addIssue({
        code: "custom",
        path: ["name"],
        message: `the tool name ${JSON.stringify(name)} may only have letters, digits, _ and -`,
      });
  });

/** One MCP server a session may use, discriminated on `transport`. */
export type McpServerSpec =
  | {
      transport: "stdio";
      command: string;
      args: readonly string[];
      env: Readonly<Record<string, string>>;
    }
  | { transport: "http"; url: string; headers?: Readonly<Record<string, string>> }
  | { transport: "inproc"; tools: readonly InprocTool[] };
const stringMap = idRecord(z.string());
export const McpServerSpecSchema: z.ZodType<McpServerSpec> = z.discriminatedUnion("transport", [
  z.object({
    transport: z.literal("stdio"),
    command: z.string().min(1),
    args: z.array(z.string()),
    env: stringMap,
  }),
  z.object({
    transport: z.literal("http"),
    url: z.url({ protocol: /^https?$/ }),
    headers: stringMap.exactOptional(),
  }),
  z.object({ transport: z.literal("inproc"), tools: z.array(InprocToolSchema) }),
]);

/** The run limits a start may set. */
export interface RunLimits {
  maxTurns?: number;
}
export const RunLimitsSchema: z.ZodType<RunLimits> = z.object({
  maxTurns: z.number().int().positive().exactOptional(),
});

/**
 * How to start a session. Every isolation field is an explicit choice: `inherit` (or `none`, or absent)
 * keeps the engine's own configuration, anything else is restrictive and counts only when the backend
 * lists the field in Capabilities.isolation. `handle` asks for a minted handle; `resume` names the handle
 * to continue, and `fork` continues it under a new handle. An optional field set to undefined counts as
 * absent, in StartSpecSchema and checkSpec alike.
 */
export interface StartSpec {
  cwd: string;
  handle?: string;
  resume?: string;
  fork?: boolean;
  settings?: Settings;
  limits?: RunLimits;
  tools: ToolsSpec;
  settingSources: "inherit" | readonly string[];
  plugins: "inherit" | readonly string[];
  mcp: "inherit" | { strict: Readonly<Record<string, McpServerSpec>> };
  systemPromptAppend?: string;
  writeFence: "cwd" | "none";
  env: "inherit" | { only: Readonly<Record<string, string>> };
  /**
   * The host decides about every tool call that may change something, as it must when it has modes of its own.
   * The engine then also asks about the tools of its own that it otherwise runs unasked. Needs
   * Capabilities.hostPolicy.
   */
  hostPolicy?: boolean;
}
export const StartSpecSchema: z.ZodType<StartSpec> = absentUndefined(
  z.object({
    cwd: z.string().min(1),
    handle: z.string().min(1).exactOptional(),
    resume: z.string().min(1).exactOptional(),
    fork: z.boolean().exactOptional(),
    settings: SettingsSchema.exactOptional(),
    limits: RunLimitsSchema.exactOptional(),
    tools: ToolsSpecSchema,
    settingSources: z.union([z.literal("inherit"), z.array(z.string())]),
    plugins: z.union([z.literal("inherit"), z.array(z.string())]),
    mcp: z.union([z.literal("inherit"), z.object({ strict: idRecord(McpServerSpecSchema) })]),
    systemPromptAppend: z.string().exactOptional(),
    writeFence: z.enum(["cwd", "none"]),
    env: z.union([z.literal("inherit"), z.object({ only: stringMap })]),
    hostPolicy: z.boolean().exactOptional(),
  }),
);

/**
 * What a backend announces; nothing is inferred. `isolation` lists only the restrictive values a probe
 * has proven. `settleBoundMs` bounds how long a pending Outcome may take to settle.
 */
export interface Capabilities {
  commands: readonly CommandOp[];
  requestKinds: readonly RequestKind[];
  midTurnSend: MidTurnSend;
  liveSettings: boolean;
  persistentProcess: boolean;
  mintHandle: boolean;
  fork: boolean;
  history: boolean;
  subagents: boolean;
  hooks: boolean;
  compaction: boolean;
  perTurn: readonly TurnInputField[];
  mcpTransports: readonly McpTransport[];
  isolation: readonly Isolation[];
  limits: readonly Limit[];
  settleBoundMs: number;
  /**
   * Set when an engine started with StartSpec.hostPolicy puts every tool call that may change something to
   * the host as a permission request, so that modes made by the host can hold. `mode` is the engine mode that
   * does so; an engine without modes leaves it out. Absent when the engine decides about some tools by itself.
   */
  hostPolicy?: { mode?: string };
  /** Every call of an in-process tool gets its `callId`. */
  callIds?: boolean;
  /**
   * The backend keeps the conversation itself, so it closes a call whose result was lost with the host: before the
   * next answer it asks the tool's `recover` and never runs the call again. Needs `callIds`.
   */
  recoversCalls?: boolean;
}
export const CapabilitiesSchema: z.ZodType<Capabilities> = z.object({
  commands: z.array(CommandOpSchema),
  requestKinds: z.array(RequestKindSchema),
  midTurnSend: MidTurnSendSchema,
  liveSettings: z.boolean(),
  persistentProcess: z.boolean(),
  mintHandle: z.boolean(),
  fork: z.boolean(),
  history: z.boolean(),
  subagents: z.boolean(),
  hooks: z.boolean(),
  compaction: z.boolean(),
  perTurn: z.array(TurnInputFieldSchema),
  mcpTransports: z.array(McpTransportSchema),
  isolation: z.array(IsolationSchema),
  limits: z.array(LimitSchema),
  settleBoundMs: z.number().int().positive(),
  hostPolicy: z.object({ mode: z.string().min(1).exactOptional() }).exactOptional(),
  callIds: z.boolean().exactOptional(),
  recoversCalls: z.boolean().exactOptional(),
});

/**
 * The least a backend can announce: send and interrupt, no requests, no mid-turn send, nothing per turn,
 * no isolation, and pending outcomes settled within 5 s. A backend spreads its own fields over it, as in
 * `{ ...MINIMAL_CAPABILITIES, requestKinds: ["permission"], commands: ["send", "interrupt", "respond"] }`.
 */
export const MINIMAL_CAPABILITIES: Capabilities = {
  commands: ["send", "interrupt"],
  requestKinds: [],
  midTurnSend: "none",
  liveSettings: false,
  persistentProcess: false,
  mintHandle: false,
  fork: false,
  history: false,
  subagents: false,
  hooks: false,
  compaction: false,
  perTurn: [],
  mcpTransports: [],
  isolation: [],
  limits: [],
  settleBoundMs: 5_000,
};

/** How a command settled. `delivery` tells where a send went; `data` is the command's own answer. */
export type Settled<T = Json> =
  | { status: "ok"; delivery?: Delivery; data?: T }
  | { status: "refused"; reason: Refusal; message?: string }
  | { status: "error"; message: string };
/** What dispatch returns: settled now, or a promise that never rejects and settles within settleBoundMs. */
export type Outcome = Settled | { status: "pending"; settled: Promise<Settled> };

/** What a backend is given at start. Every event goes through `emit`; the backend owns no clock or ids. */
export interface BackendDeps {
  emit(b: AgentEventBody): void;
  clock: Clock;
  ids: IdSource;
  logger?: Logger;
}

/** One running session. dispatch never throws; stop resolves after session_exited was emitted. */
export interface AgentSession {
  dispatch(c: AgentCommand): Outcome;
  stop(graceMs?: number): Promise<void>;
}

export const HistoryFailures: Failures<{ not_found: {}; unreadable: {} }> = defineFailures({
  not_found: z.object({}),
  unreadable: z.object({}),
});
export type HistoryFailure = FailureOf<typeof HistoryFailures>;

/** One past session as a history listing names it. */
export interface HistoryEntry {
  handle: string;
  summary?: string;
  updatedAt?: string;
}

/** The backend seam. readHistory and listHistory exist exactly when Capabilities.history is true. */
export interface AgentBackend {
  readonly id: string;
  capabilities(): Capabilities;
  start(spec: StartSpec, deps: BackendDeps): AgentSession;
  readHistory?(
    handle: string,
    o?: { cwd?: string },
  ): Promise<Result<readonly AgentEventBody[], HistoryFailure>>;
  listHistory?(o?: { cwd?: string }): AsyncIterable<HistoryEntry>;
}
