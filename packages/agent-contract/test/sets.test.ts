// Exhaustiveness fixtures: one table per closed set, checked by `satisfies`, so adding a member without
// handling it fails typecheck; and each set's schema accepts exactly its members.
import { composeVersionOf, defineEventTypes, RESERVED_PREFIXES } from "@keel-kit/event-log";
import { assertNever } from "@keel-kit/result/invariant";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  AGENT_EVENT_SCHEMAS,
  AGENT_EVENT_TYPES,
  type AgentEventBody,
  type AgentEventType,
  ALLOW_SCOPES,
  type AllowScope,
  AllowScopeSchema,
  agentEventTypes,
  CLOSE_HOWS,
  type CloseHow,
  CloseHowSchema,
  COMMAND_OPS,
  type CommandOp,
  CommandOpSchema,
  DECIDED_BY,
  DECISION_KINDS,
  DELIVERIES,
  DELTA_CHANNELS,
  type DecidedBy,
  DecidedBySchema,
  type DecisionKind,
  DecisionKindSchema,
  type Delivery,
  DeliverySchema,
  type DeltaChannel,
  DeltaChannelSchema,
  ENDINGS,
  type Ending,
  EndingSchema,
  EXIT_REASONS,
  type ExitReason,
  ExitReasonSchema,
  IMAGE_MEDIA_TYPES,
  type ImageMediaType,
  ImageMediaTypeSchema,
  ISOLATION,
  type Isolation,
  IsolationSchema,
  ITEM_KINDS,
  type ItemKind,
  ItemKindSchema,
  isTerminalToolStatus,
  LIMITS,
  type Limit,
  LimitSchema,
  MCP_TRANSPORTS,
  type McpTransport,
  McpTransportSchema,
  MID_TURN_SENDS,
  type MidTurnSend,
  MidTurnSendSchema,
  NOTICE_KINDS,
  type NoticeKind,
  NoticeKindSchema,
  OFFERED,
  type Offered,
  OfferedSchema,
  PHASES,
  type Phase,
  PhaseSchema,
  REFUSALS,
  REQUEST_KINDS,
  type Refusal,
  RefusalSchema,
  type RequestKind,
  RequestKindSchema,
  RISKS,
  type Risk,
  RiskSchema,
  STEP_STATUSES,
  type StepStatus,
  StepStatusSchema,
  TERMINAL_TOOL_STATUSES,
  TOOL_FAMILIES,
  TOOL_STATUSES,
  type ToolFamily,
  ToolFamilySchema,
  type ToolStatus,
  ToolStatusSchema,
  TURN_END_REASONS,
  TURN_INPUT_FIELDS,
  TURN_OUTCOMES,
  type TurnEndReason,
  TurnEndReasonSchema,
  type TurnInput,
  type TurnInputField,
  TurnInputFieldSchema,
  type TurnOutcome,
  TurnOutcomeSchema,
} from "../src/index.ts";

// One entry per member; a missing or extra key fails typecheck.
const itemKinds = { prompt: 0, text: 0, reasoning: 0, tool: 0, boundary: 0 } satisfies Record<
  ItemKind,
  0
>;
const toolFamilies = {
  shell: 0,
  read: 0,
  write: 0,
  search: 0,
  web: 0,
  mcp: 0,
  agent: 0,
  other: 0,
} satisfies Record<ToolFamily, 0>;
const toolStatuses = {
  pending: false,
  running: false,
  background: false,
  completed: true,
  failed: true,
  denied: true,
  cancelled: true,
} satisfies Record<ToolStatus, boolean>;
const requestKinds = { permission: 0, question: 0, form: 0 } satisfies Record<RequestKind, 0>;
const offered = { allow_once: 0, allow_session: 0, deny: 0, cancel: 0 } satisfies Record<
  Offered,
  0
>;
const risks = { ordinary: 0, guarded: 0, decision: 0 } satisfies Record<Risk, 0>;
const deliveries = {
  queued: 0,
  started: 0,
  steered: 0,
  delivered: 0,
  withdrawn: 0,
  failed: 0,
} satisfies Record<Delivery, 0>;
const noticeKinds = {
  retrying: 0,
  rate_limited: 0,
  storage_loss: 0,
  safety: 0,
  mode_not_offered: 0,
  other: 0,
} satisfies Record<NoticeKind, 0>;
const deltaChannels = { text: 0, tool_input: 0, tool_output: 0 } satisfies Record<DeltaChannel, 0>;
const turnOutcomes = { completed: 0, interrupted: 0, failed: 0 } satisfies Record<TurnOutcome, 0>;
const turnEndReasons = { limit: 0, lost: 0 } satisfies Record<TurnEndReason, 0>;
const endings = { stopped: 0, interrupted: 0, limit: 0, failed: 0 } satisfies Record<Ending, 0>;
const stepStatuses = { todo: 0, now: 0, done: 0 } satisfies Record<StepStatus, 0>;
const exitReasons = {
  stopped: 0,
  idle: 0,
  crashed: 0,
  spawn_failed: 0,
  handshake_failed: 0,
  auth_required: 0,
  engine_mismatch: 0,
  spec_rejected: 0,
} satisfies Record<ExitReason, 0>;
const refusals = {
  unsupported: 0,
  not_ready: 0,
  not_running: 0,
  busy: 0,
  unknown_request: 0,
  rejected: 0,
  timeout: 0,
} satisfies Record<Refusal, 0>;
const phases = {
  dormant: 0,
  starting: 0,
  idle: 0,
  working: 0,
  needs_input: 0,
  backing_off: 0,
  failed: 0,
} satisfies Record<Phase, 0>;
const isolation = {
  tools: 0,
  settingSources: 0,
  plugins: 0,
  mcp: 0,
  systemPromptAppend: 0,
  env: 0,
  writeFence: 0,
} satisfies Record<Isolation, 0>;
const decidedBy = { person: 0, policy: 0, backend: 0 } satisfies Record<DecidedBy, 0>;
const closeHows = { answered: 0, cancelled: 0, expired: 0 } satisfies Record<CloseHow, 0>;
const commandOps = {
  send: 0,
  interrupt: 0,
  withdraw: 0,
  respond: 0,
  configure: 0,
} satisfies Record<CommandOp, 0>;
const decisionKinds = { allow: 0, deny: 0, cancel: 0, answer: 0, submit: 0 } satisfies Record<
  DecisionKind,
  0
>;
const allowScopes = { once: 0, session: 0 } satisfies Record<AllowScope, 0>;
const mediaTypes = {
  "image/jpeg": 0,
  "image/png": 0,
  "image/gif": 0,
  "image/webp": 0,
} satisfies Record<ImageMediaType, 0>;
const midTurnSends = { none: 0, queue: 0, steer: 0 } satisfies Record<MidTurnSend, 0>;
const mcpTransports = { stdio: 0, http: 0, inproc: 0 } satisfies Record<McpTransport, 0>;
const limits = { maxTurns: 0 } satisfies Record<Limit, 0>;
const turnInputFields = { systemPromptAppend: 0, tools: 0, context: 0 } satisfies Record<
  TurnInputField,
  0
> &
  Record<keyof TurnInput, 0>;
const eventTypes = {
  session_ready: 0,
  settings: 0,
  turn_started: 0,
  item_open: 0,
  item_delta: 0,
  item_final: 0,
  item_enrich: 0,
  tool_update: 0,
  request_open: 0,
  request_closed: 0,
  notice: 0,
  turn_ended: 0,
  session_exited: 0,
} satisfies Record<AgentEventType, 0>;

/** An exhaustive switch over the event arms: a new arm without a case fails typecheck here. */
function armName(b: AgentEventBody): AgentEventType {
  switch (b.type) {
    case "session_ready":
    case "settings":
    case "turn_started":
    case "item_open":
    case "item_delta":
    case "item_final":
    case "item_enrich":
    case "tool_update":
    case "request_open":
    case "request_closed":
    case "notice":
    case "turn_ended":
    case "session_exited":
      return b.type;
    default:
      return assertNever(b);
  }
}

const SETS: [string, readonly string[], Record<string, unknown>, z.ZodType][] = [
  ["ITEM_KINDS", ITEM_KINDS, itemKinds, ItemKindSchema],
  ["TOOL_FAMILIES", TOOL_FAMILIES, toolFamilies, ToolFamilySchema],
  ["TOOL_STATUSES", TOOL_STATUSES, toolStatuses, ToolStatusSchema],
  ["REQUEST_KINDS", REQUEST_KINDS, requestKinds, RequestKindSchema],
  ["OFFERED", OFFERED, offered, OfferedSchema],
  ["RISKS", RISKS, risks, RiskSchema],
  ["DELIVERIES", DELIVERIES, deliveries, DeliverySchema],
  ["NOTICE_KINDS", NOTICE_KINDS, noticeKinds, NoticeKindSchema],
  ["DELTA_CHANNELS", DELTA_CHANNELS, deltaChannels, DeltaChannelSchema],
  ["TURN_OUTCOMES", TURN_OUTCOMES, turnOutcomes, TurnOutcomeSchema],
  ["TURN_END_REASONS", TURN_END_REASONS, turnEndReasons, TurnEndReasonSchema],
  ["ENDINGS", ENDINGS, endings, EndingSchema],
  ["STEP_STATUSES", STEP_STATUSES, stepStatuses, StepStatusSchema],
  ["EXIT_REASONS", EXIT_REASONS, exitReasons, ExitReasonSchema],
  ["REFUSALS", REFUSALS, refusals, RefusalSchema],
  ["PHASES", PHASES, phases, PhaseSchema],
  ["ISOLATION", ISOLATION, isolation, IsolationSchema],
  ["DECIDED_BY", DECIDED_BY, decidedBy, DecidedBySchema],
  ["CLOSE_HOWS", CLOSE_HOWS, closeHows, CloseHowSchema],
  ["COMMAND_OPS", COMMAND_OPS, commandOps, CommandOpSchema],
  ["DECISION_KINDS", DECISION_KINDS, decisionKinds, DecisionKindSchema],
  ["ALLOW_SCOPES", ALLOW_SCOPES, allowScopes, AllowScopeSchema],
  ["IMAGE_MEDIA_TYPES", IMAGE_MEDIA_TYPES, mediaTypes, ImageMediaTypeSchema],
  ["MID_TURN_SENDS", MID_TURN_SENDS, midTurnSends, MidTurnSendSchema],
  ["MCP_TRANSPORTS", MCP_TRANSPORTS, mcpTransports, McpTransportSchema],
  ["LIMITS", LIMITS, limits, LimitSchema],
  ["TURN_INPUT_FIELDS", TURN_INPUT_FIELDS, turnInputFields, TurnInputFieldSchema],
];

describe("closed sets", () => {
  it.each(SETS)("%s: the table names exactly its members", (_name, members, table) => {
    expect(Object.keys(table).toSorted()).toEqual([...members].toSorted());
    expect(new Set(members).size).toBe(members.length);
  });

  it.each(SETS)(
    "%s: the schema takes each member and nothing else",
    (_name, members, _t, schema) => {
      for (const m of members) expect(schema.safeParse(m).success).toBe(true);
      expect(schema.safeParse("not-a-member").success).toBe(false);
      expect(schema.safeParse(undefined).success).toBe(false);
    },
  );

  it("terminal statuses are exactly the ones the table marks", () => {
    for (const s of TOOL_STATUSES) expect(isTerminalToolStatus(s)).toBe(toolStatuses[s]);
    expect(TERMINAL_TOOL_STATUSES.every((s) => toolStatuses[s])).toBe(true);
  });
});

describe("event arms", () => {
  it("the 13 arm names, the schema record and the table agree", () => {
    expect(AGENT_EVENT_TYPES).toHaveLength(13);
    expect(Object.keys(AGENT_EVENT_SCHEMAS).toSorted()).toEqual([...AGENT_EVENT_TYPES].toSorted());
    expect(Object.keys(eventTypes).toSorted()).toEqual([...AGENT_EVENT_TYPES].toSorted());
    expect(armName({ type: "notice", notice: { kind: "other" } })).toBe("notice");
  });

  it("are registered bare, at version 1, with no dot and no reserved prefix", () => {
    expect(agentEventTypes.prefix).toBe("");
    expect(agentEventTypes.version).toBe(1);
    for (const name of AGENT_EVENT_TYPES) {
      expect(name).not.toContain(".");
      for (const p of RESERVED_PREFIXES) expect(name.startsWith(p)).toBe(false);
    }
  });

  it("compose with the other registries of a log", () => {
    const ui = defineEventTypes({
      prefix: "ui.",
      version: 1,
      types: { "ui.request": z.object({ type: z.literal("ui.request") }) },
    });
    const versionOf = composeVersionOf(agentEventTypes, ui);
    expect(versionOf({ type: "item_open" })).toBe(1);
    expect(versionOf({ type: "ui.request" })).toBe(1);
  });
});
