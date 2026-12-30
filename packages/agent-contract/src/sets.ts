// Every closed set of the agent vocabulary: an `as const` tuple, its union type and its schema.
import { z } from "zod";

/** What an item in a turn is. `boundary` marks a context boundary such as a compaction. */
export const ITEM_KINDS: readonly ["prompt", "text", "reasoning", "tool", "boundary"] = [
  "prompt",
  "text",
  "reasoning",
  "tool",
  "boundary",
];
export type ItemKind = (typeof ITEM_KINDS)[number];
export const ItemKindSchema: z.ZodType<ItemKind> = z.enum(ITEM_KINDS);

/** The neutral family of a tool, whatever the backend calls it. */
export const TOOL_FAMILIES: readonly [
  "shell",
  "read",
  "write",
  "search",
  "web",
  "mcp",
  "agent",
  "other",
] = ["shell", "read", "write", "search", "web", "mcp", "agent", "other"];
export type ToolFamily = (typeof TOOL_FAMILIES)[number];
export const ToolFamilySchema: z.ZodType<ToolFamily> = z.enum(TOOL_FAMILIES);

export const TOOL_STATUSES: readonly [
  "pending",
  "running",
  "background",
  "completed",
  "failed",
  "denied",
  "cancelled",
] = ["pending", "running", "background", "completed", "failed", "denied", "cancelled"];
export type ToolStatus = (typeof TOOL_STATUSES)[number];
export const ToolStatusSchema: z.ZodType<ToolStatus> = z.enum(TOOL_STATUSES);

/** The statuses a tool never leaves once reached. */
export const TERMINAL_TOOL_STATUSES: readonly ["completed", "failed", "denied", "cancelled"] = [
  "completed",
  "failed",
  "denied",
  "cancelled",
];
export type TerminalToolStatus = (typeof TERMINAL_TOOL_STATUSES)[number];

const TERMINAL: ReadonlySet<ToolStatus> = new Set<ToolStatus>(TERMINAL_TOOL_STATUSES);

/** True when a tool in this status never changes status again. */
export function isTerminalToolStatus(s: ToolStatus): s is TerminalToolStatus {
  return TERMINAL.has(s);
}

export const REQUEST_KINDS: readonly ["permission", "question", "form"] = [
  "permission",
  "question",
  "form",
];
export type RequestKind = (typeof REQUEST_KINDS)[number];
export const RequestKindSchema: z.ZodType<RequestKind> = z.enum(REQUEST_KINDS);

/** The decisions a request offers. An answer to a question and a form's submit need no entry. */
export const OFFERED: readonly ["allow_once", "allow_session", "deny", "cancel"] = [
  "allow_once",
  "allow_session",
  "deny",
  "cancel",
];
export type Offered = (typeof OFFERED)[number];
export const OfferedSchema: z.ZodType<Offered> = z.enum(OFFERED);

/** How much a request matters: a policy may deny a `decision`, but only a person can allow it. */
export const RISKS: readonly ["ordinary", "guarded", "decision"] = [
  "ordinary",
  "guarded",
  "decision",
];
export type Risk = (typeof RISKS)[number];
export const RiskSchema: z.ZodType<Risk> = z.enum(RISKS);

/** Where a sent prompt is: waiting, opening a turn, steered into one, written, taken back or lost. */
export const DELIVERIES: readonly [
  "queued",
  "started",
  "steered",
  "delivered",
  "withdrawn",
  "failed",
] = ["queued", "started", "steered", "delivered", "withdrawn", "failed"];
export type Delivery = (typeof DELIVERIES)[number];
export const DeliverySchema: z.ZodType<Delivery> = z.enum(DELIVERIES);

export const NOTICE_KINDS: readonly [
  "retrying",
  "rate_limited",
  "storage_loss",
  "safety",
  "mode_not_offered",
  "other",
] = ["retrying", "rate_limited", "storage_loss", "safety", "mode_not_offered", "other"];
export type NoticeKind = (typeof NOTICE_KINDS)[number];
export const NoticeKindSchema: z.ZodType<NoticeKind> = z.enum(NOTICE_KINDS);

/** The stream an item_delta appends to. */
export const DELTA_CHANNELS: readonly ["text", "tool_input", "tool_output"] = [
  "text",
  "tool_input",
  "tool_output",
];
export type DeltaChannel = (typeof DELTA_CHANNELS)[number];
export const DeltaChannelSchema: z.ZodType<DeltaChannel> = z.enum(DELTA_CHANNELS);

export const TURN_OUTCOMES: readonly ["completed", "interrupted", "failed"] = [
  "completed",
  "interrupted",
  "failed",
];
export type TurnOutcome = (typeof TURN_OUTCOMES)[number];
export const TurnOutcomeSchema: z.ZodType<TurnOutcome> = z.enum(TURN_OUTCOMES);

/**
 * Why a turn ended without completing, where its outcome alone does not say. `limit`: a limit the app set, such
 * as a budget or a number of steps, let it go no further. `lost`: the host or the engine went away in the middle.
 */
export const TURN_END_REASONS: readonly ["limit", "lost"] = ["limit", "lost"];
export type TurnEndReason = (typeof TURN_END_REASONS)[number];
export const TurnEndReasonSchema: z.ZodType<TurnEndReason> = z.enum(TURN_END_REASONS);

/** How the last answer of a session ended when it did not complete. `endingOf` in ./transcript derives it. */
export const ENDINGS: readonly ["stopped", "interrupted", "limit", "failed"] = [
  "stopped",
  "interrupted",
  "limit",
  "failed",
];
export type Ending = (typeof ENDINGS)[number];
export const EndingSchema: z.ZodType<Ending> = z.enum(ENDINGS);

/** Where one step of the assistant's list stands (see stepsTool). */
export const STEP_STATUSES: readonly ["todo", "now", "done"] = ["todo", "now", "done"];
export type StepStatus = (typeof STEP_STATUSES)[number];
export const StepStatusSchema: z.ZodType<StepStatus> = z.enum(STEP_STATUSES);

export const EXIT_REASONS: readonly [
  "stopped",
  "idle",
  "crashed",
  "spawn_failed",
  "handshake_failed",
  "auth_required",
  "engine_mismatch",
  "spec_rejected",
] = [
  "stopped",
  "idle",
  "crashed",
  "spawn_failed",
  "handshake_failed",
  "auth_required",
  "engine_mismatch",
  "spec_rejected",
];
export type ExitReason = (typeof EXIT_REASONS)[number];
export const ExitReasonSchema: z.ZodType<ExitReason> = z.enum(EXIT_REASONS);

/** Why a command was refused. */
export const REFUSALS: readonly [
  "unsupported",
  "not_ready",
  "not_running",
  "busy",
  "unknown_request",
  "rejected",
  "timeout",
] = ["unsupported", "not_ready", "not_running", "busy", "unknown_request", "rejected", "timeout"];
export type Refusal = (typeof REFUSALS)[number];
export const RefusalSchema: z.ZodType<Refusal> = z.enum(REFUSALS);

/** The phase of a session. The fold derives every phase but `starting` and `backing_off`, which only a manager knows. */
export const PHASES: readonly [
  "dormant",
  "starting",
  "idle",
  "working",
  "needs_input",
  "backing_off",
  "failed",
] = ["dormant", "starting", "idle", "working", "needs_input", "backing_off", "failed"];
export type Phase = (typeof PHASES)[number];
export const PhaseSchema: z.ZodType<Phase> = z.enum(PHASES);

/** The StartSpec fields a backend may enforce restrictively; Capabilities.isolation lists the proven ones. */
export const ISOLATION: readonly [
  "tools",
  "settingSources",
  "plugins",
  "mcp",
  "systemPromptAppend",
  "env",
  "writeFence",
] = ["tools", "settingSources", "plugins", "mcp", "systemPromptAppend", "env", "writeFence"];
export type Isolation = (typeof ISOLATION)[number];
export const IsolationSchema: z.ZodType<Isolation> = z.enum(ISOLATION);

/** Who closed a request. */
export const DECIDED_BY: readonly ["person", "policy", "backend"] = ["person", "policy", "backend"];
export type DecidedBy = (typeof DECIDED_BY)[number];
export const DecidedBySchema: z.ZodType<DecidedBy> = z.enum(DECIDED_BY);

/** How a request closed. */
export const CLOSE_HOWS: readonly ["answered", "cancelled", "expired"] = [
  "answered",
  "cancelled",
  "expired",
];
export type CloseHow = (typeof CLOSE_HOWS)[number];
export const CloseHowSchema: z.ZodType<CloseHow> = z.enum(CLOSE_HOWS);

/** The five commands, by their `op`. Capabilities.commands lists the ones a backend takes. */
export const COMMAND_OPS: readonly ["send", "interrupt", "withdraw", "respond", "configure"] = [
  "send",
  "interrupt",
  "withdraw",
  "respond",
  "configure",
];
export type CommandOp = (typeof COMMAND_OPS)[number];
export const CommandOpSchema: z.ZodType<CommandOp> = z.enum(COMMAND_OPS);

export const DECISION_KINDS: readonly ["allow", "deny", "cancel", "answer", "submit"] = [
  "allow",
  "deny",
  "cancel",
  "answer",
  "submit",
];
export type DecisionKind = (typeof DECISION_KINDS)[number];
export const DecisionKindSchema: z.ZodType<DecisionKind> = z.enum(DECISION_KINDS);

/** How long an allow holds: this call, or the rest of the session. */
export const ALLOW_SCOPES: readonly ["once", "session"] = ["once", "session"];
export type AllowScope = (typeof ALLOW_SCOPES)[number];
export const AllowScopeSchema: z.ZodType<AllowScope> = z.enum(ALLOW_SCOPES);

/** The image types a Part may carry inline. */
export const IMAGE_MEDIA_TYPES: readonly ["image/jpeg", "image/png", "image/gif", "image/webp"] = [
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/webp",
];
export type ImageMediaType = (typeof IMAGE_MEDIA_TYPES)[number];
export const ImageMediaTypeSchema: z.ZodType<ImageMediaType> = z.enum(IMAGE_MEDIA_TYPES);

/**
 * How a send that arrives during a turn is handled: refused, queued until the turn ends, or steered in. An engine
 * that takes a steered message at once settles the send `steered`. One that reads it only between two steps
 * settles it `queued` and closes the prompt item with the delivery `steered` when it has read it. A message
 * that still waits when its turn is interrupted is closed `withdrawn` and never starts a turn.
 *
 * A message that is read within a turn joins that turn and its TurnInput. One that brings `tools` or
 * `systemPromptAppend` of its own is never steered. It waits for a turn of its own, so that a narrower choice of tools
 * is not bypassed.
 */
export const MID_TURN_SENDS: readonly ["none", "queue", "steer"] = ["none", "queue", "steer"];
export type MidTurnSend = (typeof MID_TURN_SENDS)[number];
export const MidTurnSendSchema: z.ZodType<MidTurnSend> = z.enum(MID_TURN_SENDS);

export const MCP_TRANSPORTS: readonly ["stdio", "http", "inproc"] = ["stdio", "http", "inproc"];
export type McpTransport = (typeof MCP_TRANSPORTS)[number];
export const McpTransportSchema: z.ZodType<McpTransport> = z.enum(MCP_TRANSPORTS);

/** The run limits a StartSpec may set; Capabilities.limits lists the ones a backend enforces. */
export const LIMITS: readonly ["maxTurns"] = ["maxTurns"];
export type Limit = (typeof LIMITS)[number];
export const LimitSchema: z.ZodType<Limit> = z.enum(LIMITS);

/** The TurnInput fields; Capabilities.perTurn lists the ones a backend applies to one turn. */
export const TURN_INPUT_FIELDS: readonly ["systemPromptAppend", "tools", "context"] = [
  "systemPromptAppend",
  "tools",
  "context",
];
export type TurnInputField = (typeof TURN_INPUT_FIELDS)[number];
export const TurnInputFieldSchema: z.ZodType<TurnInputField> = z.enum(TURN_INPUT_FIELDS);
