// The 13 agent event arms, their schemas, and the bare-prefix event-type registry that stores them.
import type { Json } from "@keel-kit/base";
import { defineEventTypes, type EventTypeRegistry } from "@keel-kit/event-log";
import { z } from "zod";
import {
  type AgentRequest,
  AgentRequestSchema,
  type Decision,
  DecisionSchema,
  JsonRecordSchema,
  JsonSchema,
  type Notice,
  NoticeSchema,
  type Offers,
  OffersSchema,
  type Part,
  PartSchema,
  type Settings,
  SettingsSchema,
  storableText,
  type ToolCall,
  ToolCallSchema,
  type Usage,
  UsageSchema,
} from "./schemas.ts";
import {
  type CloseHow,
  CloseHowSchema,
  type DecidedBy,
  DecidedBySchema,
  type Delivery,
  DeliverySchema,
  type DeltaChannel,
  DeltaChannelSchema,
  type ExitReason,
  ExitReasonSchema,
  type ItemKind,
  ItemKindSchema,
  type ToolStatus,
  ToolStatusSchema,
  type TurnEndReason,
  TurnEndReasonSchema,
  type TurnOutcome,
  TurnOutcomeSchema,
} from "./sets.ts";

/**
 * The session is up: its handle, its settings and what it offers. Re-emitted within a session only when
 * the handle changes; the fold reads a session_ready that repeats the handle it holds as a new session of
 * that handle (a restart without session_exited) and ends what the old one left open.
 */
export interface SessionReadyEvent {
  type: "session_ready";
  handle: string;
  settings: Settings;
  offers?: Offers;
}
/** Settings now in force; `pending` holds requested settings that apply from the next turn. */
export interface SettingsEvent {
  type: "settings";
  settings: Settings;
  pending?: Settings;
}
/** A turn began, carrying the sends it consumed. */
export interface TurnStartedEvent {
  type: "turn_started";
  turnId: string;
  clientIds: readonly string[];
}
/**
 * An item appears; the first open fixes its position. `parentId` nests an item under the tool item of a
 * subagent. A prompt item carries the send's `clientId`, `content` and `meta`, copied verbatim, and its
 * `delivery` (default `delivered`; the fold reads a delivered or queued prompt as `started` once a
 * turn_started names its clientId). A tool item carries `tool`; a text or reasoning item may carry `text`.
 */
export interface ItemOpenEvent {
  type: "item_open";
  itemId: string;
  kind: ItemKind;
  turnId?: string;
  parentId?: string;
  clientId?: string;
  content?: readonly Part[];
  meta?: Record<string, Json>;
  delivery?: Delivery;
  tool?: ToolCall;
  text?: string;
}
/** Text appended to one channel of an item. */
export interface ItemDeltaEvent {
  type: "item_delta";
  itemId: string;
  channel: DeltaChannel;
  text: string;
}
/**
 * The complete content of an item, superseding its deltas: `text` for text and reasoning, `tool` (with its
 * complete input), `output` and `status` for a tool, `delivery` for a prompt that was withdrawn or failed, or
 * that waited and was then read by the running turn (`steered`).
 *
 * `lost` marks a call whose result got lost, because the host went away or a stop cut the call off while it ran.
 * With `cancelled` nobody knows whether it took effect. With `completed` or `failed` it is the recorded result,
 * found later: a second final of the item, also from a later session, which takes the place of the first. It
 * changes no other item.
 */
export interface ItemFinalEvent {
  type: "item_final";
  itemId: string;
  text?: string;
  tool?: ToolCall;
  output?: Json;
  status?: ToolStatus;
  lost?: true;
  delivery?: Delivery;
}
/** Extra data about an item (a title, a file path, a duration); never replaces its content. */
export interface ItemEnrichEvent {
  type: "item_enrich";
  itemId: string;
  data: Record<string, Json>;
}
/** A tool's status changed, with its output so far. */
export interface ToolUpdateEvent {
  type: "tool_update";
  itemId: string;
  status: ToolStatus;
  output?: Json;
}
/** `by: "policy"` says that the host's policy has already answered, so no person is asked. A backend never sets it. */
export interface RequestOpenEvent {
  type: "request_open";
  request: AgentRequest;
  by?: "policy";
}
export interface RequestClosedEvent {
  type: "request_closed";
  requestKey: string;
  how: CloseHow;
  decision?: Decision;
  by?: DecidedBy;
}
export interface NoticeEvent {
  type: "notice";
  notice: Notice;
}
/**
 * A turn ended. `error` is the backend's text for a failed turn. `reason` tells a limit and a lost host or engine
 * from every other end, and a completed turn has none. Usage and cost cover the whole turn.
 */
export interface TurnEndedEvent {
  type: "turn_ended";
  turnId: string;
  outcome: TurnOutcome;
  reason?: TurnEndReason;
  error?: string;
  usage?: Usage;
  costUsd?: number;
}
export interface SessionExitedEvent {
  type: "session_exited";
  reason: ExitReason;
  resumable: boolean;
  message?: string;
}

/** One event a backend emits, discriminated on `type`. The log stores it untranslated. */
export type AgentEventBody =
  | SessionReadyEvent
  | SettingsEvent
  | TurnStartedEvent
  | ItemOpenEvent
  | ItemDeltaEvent
  | ItemFinalEvent
  | ItemEnrichEvent
  | ToolUpdateEvent
  | RequestOpenEvent
  | RequestClosedEvent
  | NoticeEvent
  | TurnEndedEvent
  | SessionExitedEvent;
export type AgentEventType = AgentEventBody["type"];

/** The 13 arm names, in the order of AgentEventBody. */
export const AGENT_EVENT_TYPES: readonly [
  "session_ready",
  "settings",
  "turn_started",
  "item_open",
  "item_delta",
  "item_final",
  "item_enrich",
  "tool_update",
  "request_open",
  "request_closed",
  "notice",
  "turn_ended",
  "session_exited",
] = [
  "session_ready",
  "settings",
  "turn_started",
  "item_open",
  "item_delta",
  "item_final",
  "item_enrich",
  "tool_update",
  "request_open",
  "request_closed",
  "notice",
  "turn_ended",
  "session_exited",
];

const id = z.string().min(1);

const sessionReady = z.object({
  type: z.literal("session_ready"),
  handle: id,
  settings: SettingsSchema,
  offers: OffersSchema.exactOptional(),
});
const settings = z.object({
  type: z.literal("settings"),
  settings: SettingsSchema,
  pending: SettingsSchema.exactOptional(),
});
const turnStarted = z.object({
  type: z.literal("turn_started"),
  turnId: id,
  clientIds: z.array(z.string()),
});
const itemOpen = z.object({
  type: z.literal("item_open"),
  itemId: id,
  kind: ItemKindSchema,
  turnId: id.exactOptional(),
  parentId: id.exactOptional(),
  clientId: id.exactOptional(),
  content: z.array(PartSchema).exactOptional(),
  meta: JsonRecordSchema.exactOptional(),
  delivery: DeliverySchema.exactOptional(),
  tool: ToolCallSchema.exactOptional(),
  text: z.string().exactOptional(),
});
const itemDelta = z.object({
  type: z.literal("item_delta"),
  itemId: id,
  channel: DeltaChannelSchema,
  text: z.string(),
});
const itemFinal = z.object({
  type: z.literal("item_final"),
  itemId: id,
  text: z.string().exactOptional(),
  tool: ToolCallSchema.exactOptional(),
  output: JsonSchema.exactOptional(),
  status: ToolStatusSchema.exactOptional(),
  lost: z.literal(true).exactOptional(),
  delivery: DeliverySchema.exactOptional(),
});
const itemEnrich = z.object({
  type: z.literal("item_enrich"),
  itemId: id,
  data: JsonRecordSchema,
});
const toolUpdate = z.object({
  type: z.literal("tool_update"),
  itemId: id,
  status: ToolStatusSchema,
  output: JsonSchema.exactOptional(),
});
const requestOpen = z.object({
  type: z.literal("request_open"),
  request: AgentRequestSchema,
  by: z.literal("policy").exactOptional(),
});
const requestClosed = z.object({
  type: z.literal("request_closed"),
  requestKey: id,
  how: CloseHowSchema,
  decision: DecisionSchema.exactOptional(),
  by: DecidedBySchema.exactOptional(),
});
const notice = z.object({ type: z.literal("notice"), notice: NoticeSchema });
const turnEnded = z.object({
  type: z.literal("turn_ended"),
  turnId: id,
  outcome: TurnOutcomeSchema,
  reason: TurnEndReasonSchema.exactOptional(),
  error: z.string().exactOptional(),
  usage: UsageSchema.exactOptional(),
  costUsd: z.number().nonnegative().exactOptional(),
});
const sessionExited = z.object({
  type: z.literal("session_exited"),
  reason: ExitReasonSchema,
  resumable: z.boolean(),
  message: z.string().exactOptional(),
});

/** Arm name -> the schema of its whole body, `type` included. */
export type AgentEventSchemas = {
  session_ready: z.ZodType<SessionReadyEvent>;
  settings: z.ZodType<SettingsEvent>;
  turn_started: z.ZodType<TurnStartedEvent>;
  item_open: z.ZodType<ItemOpenEvent>;
  item_delta: z.ZodType<ItemDeltaEvent>;
  item_final: z.ZodType<ItemFinalEvent>;
  item_enrich: z.ZodType<ItemEnrichEvent>;
  tool_update: z.ZodType<ToolUpdateEvent>;
  request_open: z.ZodType<RequestOpenEvent>;
  request_closed: z.ZodType<RequestClosedEvent>;
  notice: z.ZodType<NoticeEvent>;
  turn_ended: z.ZodType<TurnEndedEvent>;
  session_exited: z.ZodType<SessionExitedEvent>;
};

export const AGENT_EVENT_SCHEMAS: AgentEventSchemas = {
  session_ready: sessionReady,
  settings,
  turn_started: turnStarted,
  item_open: itemOpen,
  item_delta: itemDelta,
  item_final: itemFinal,
  item_enrich: itemEnrich,
  tool_update: toolUpdate,
  request_open: requestOpen,
  request_closed: requestClosed,
  notice,
  turn_ended: turnEnded,
  session_exited: sessionExited,
};

/**
 * Any agent event body, as it enters from a backend. It refuses a string holding U+0000 or a lone
 * surrogate, which the log cannot store, and an optional field set to undefined: a body passes only in
 * the form it is stored in.
 */
export const AgentEventBodySchema: z.ZodType<AgentEventBody> = storableText(
  z.discriminatedUnion("type", [
    sessionReady,
    settings,
    turnStarted,
    itemOpen,
    itemDelta,
    itemFinal,
    itemEnrich,
    toolUpdate,
    requestOpen,
    requestClosed,
    notice,
    turnEnded,
    sessionExited,
  ]),
);

/** The agent event types, registered first in the shared log registry under the bare prefix. */
export const agentEventTypes: EventTypeRegistry<AgentEventSchemas> = defineEventTypes({
  prefix: "",
  version: 1,
  types: AGENT_EVENT_SCHEMAS,
});
