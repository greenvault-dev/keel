// The transcript fold over any registry that yields agent bodies. ./transcript binds it to agentEventTypes;
// tests bind it to registries of other versions. Not exported from any subpath.
import type { Json } from "@keel-kit/base";
import type { EventTypeRegistry } from "@keel-kit/event-log";
import type { LogRow } from "@keel-kit/event-log/feed";
import { assertNever } from "@keel-kit/result/invariant";
import type { AgentEventBody, AgentEventSchemas, ItemOpenEvent } from "./events.ts";
import type {
  AgentRequest,
  Decision,
  Notice,
  Offers,
  Part,
  Settings,
  ToolCall,
  Usage,
} from "./schemas.ts";
import {
  type CloseHow,
  type DecidedBy,
  type Delivery,
  type ExitReason,
  type ItemKind,
  isTerminalToolStatus,
  type Phase,
  type ToolStatus,
  type TurnEndReason,
  type TurnOutcome,
} from "./sets.ts";

/**
 * One item of the transcript. `seq` and `at` are those of the row that first named the item, which fixes
 * its position. `opened` is false while the item is known only from a delta, final or tool_update.
 * `text` is the text channel (the final text once `final`); `toolInput` and `toolOutput` are the tool
 * channels as streamed. `enrich` holds item_enrich data, apart from the content.
 */
export interface TranscriptItem {
  itemId: string;
  kind: ItemKind;
  seq: number;
  at: number;
  opened: boolean;
  final: boolean;
  turnId?: string;
  parentId?: string;
  clientId?: string;
  content?: readonly Part[];
  meta?: Readonly<Record<string, Json>>;
  delivery?: Delivery;
  text: string;
  toolInput: string;
  toolOutput: string;
  tool?: ToolCall;
  output?: Json;
  status?: ToolStatus;
  /** Nobody knows whether the call took effect, though its status is `cancelled`. Gone once its result was found. */
  lost?: true;
  enrich: Readonly<Record<string, Json>>;
}

/**
 * A request with its state: open until the first request_closed for its key; expired when the turn it opened
 * in ends, or the session exits, with the request still open. A subagent's request belongs to no turn, so
 * only the exit ends it.
 */
export interface TranscriptRequest {
  request: AgentRequest;
  seq: number;
  at: number;
  state: "open" | CloseHow;
  turnId?: string;
  /** The host's policy had answered before the request opened, so no person was asked. */
  unasked?: true;
  decision?: Decision;
  by?: DecidedBy;
}

/** A turn. `outcome` is absent while it runs; a session_exited ends a running turn (see applyEvents). */
export interface TranscriptTurn {
  turnId: string;
  clientIds: readonly string[];
  seq: number;
  at: number;
  outcome?: TurnOutcome;
  /** See endingOf, which reads it together with the outcome. */
  reason?: TurnEndReason;
  error?: string;
  usage?: Usage;
  costUsd?: number;
}

export interface TranscriptNotice {
  seq: number;
  at: number;
  notice: Notice;
  turnId?: string;
}

/** One position in the transcript, in log order. */
export type TranscriptEntry =
  | { type: "item"; itemId: string }
  | { type: "request"; requestKey: string }
  | { type: "notice"; seq: number }
  | { type: "turn_ended"; turnId: string };

/** The last session_exited, until the next session_ready. */
export interface TranscriptExit {
  reason: ExitReason;
  resumable: boolean;
  message?: string;
}

/**
 * The folded state of one session's log. Maps are keyed by native id; `byClientId` maps a send's clientId
 * to its prompt item. `phase` is derived: dormant before session_ready and after a resumable exit, failed
 * after one that is not resumable, needs_input while a person is asked, working during a turn, otherwise
 * idle. `head` is the highest seq folded, skipped rows included.
 */
export interface Transcript {
  items: ReadonlyMap<string, TranscriptItem>;
  order: readonly TranscriptEntry[];
  requests: ReadonlyMap<string, TranscriptRequest>;
  turns: ReadonlyMap<string, TranscriptTurn>;
  byClientId: ReadonlyMap<string, string>;
  phase: Phase;
  handle?: string;
  settings: Settings;
  pendingSettings?: Settings;
  offers?: Offers;
  notices: readonly TranscriptNotice[];
  openTurn?: string;
  lastTurn?: TranscriptTurn;
  exit?: TranscriptExit;
  head: number;
}

/** The transcript of an empty log, and the value to start over from after a feed reset. */
export function emptyTranscript(): Transcript {
  return {
    items: new Map(),
    order: [],
    requests: new Map(),
    turns: new Map(),
    byClientId: new Map(),
    phase: "dormant",
    settings: {},
    notices: [],
    head: 0,
  };
}

/** The mutable working copy of one applyEvents call; the input transcript is never touched. */
interface Draft {
  items: Map<string, TranscriptItem>;
  order: TranscriptEntry[];
  requests: Map<string, TranscriptRequest>;
  turns: Map<string, TranscriptTurn>;
  byClientId: Map<string, string>;
  notices: TranscriptNotice[];
  rest: Omit<
    Transcript,
    "items" | "order" | "requests" | "turns" | "byClientId" | "notices" | "phase"
  >;
}

function blankItem(itemId: string, kind: ItemKind, seq: number, at: number): TranscriptItem {
  return {
    itemId,
    kind,
    seq,
    at,
    opened: false,
    final: false,
    text: "",
    toolInput: "",
    toolOutput: "",
    enrich: {},
  };
}

/** The item, created at this row's position when no row named it before. */
function itemFor(
  d: Draft,
  itemId: string,
  kind: ItemKind,
  seq: number,
  at: number,
): TranscriptItem {
  const held = d.items.get(itemId);
  if (held !== undefined) return held;
  const item = blankItem(itemId, kind, seq, at);
  d.items.set(itemId, item);
  d.order.push({ type: "item", itemId });
  return item;
}

function openFields(b: ItemOpenEvent, d: Draft): Partial<TranscriptItem> {
  let delivery: Delivery | undefined = b.delivery;
  // A prompt opened after the turn that consumed it started belongs to that turn, as when it opens first.
  let turnId = b.turnId;
  if (b.kind === "prompt") {
    delivery ??= "delivered";
    const turn = d.rest.openTurn === undefined ? undefined : d.turns.get(d.rest.openTurn);
    if (b.clientId !== undefined && turn?.clientIds.includes(b.clientId) === true) {
      if (delivery === "delivered" || delivery === "queued") delivery = "started";
      turnId ??= turn.turnId;
    }
  }
  return {
    kind: b.kind,
    opened: true,
    ...(turnId === undefined ? {} : { turnId }),
    ...(b.parentId === undefined ? {} : { parentId: b.parentId }),
    ...(b.clientId === undefined ? {} : { clientId: b.clientId }),
    ...(b.content === undefined ? {} : { content: b.content }),
    ...(b.meta === undefined ? {} : { meta: b.meta }),
    ...(delivery === undefined ? {} : { delivery }),
    ...(b.tool === undefined ? {} : { tool: b.tool }),
  };
}

function nextStatus(
  held: ToolStatus | undefined,
  next: ToolStatus | undefined,
): ToolStatus | undefined {
  if (next === undefined) return held;
  if (held !== undefined && isTerminalToolStatus(held)) return held;
  return next;
}

function deltaKind(channel: "text" | "tool_input" | "tool_output"): ItemKind {
  return channel === "text" ? "text" : "tool";
}

/** A tool item still waiting for its end: no terminal status, and not finished without one. */
function unfinishedTool(item: TranscriptItem): boolean {
  if (item.kind !== "tool") return false;
  if (item.status === undefined) return !item.final;
  return !isTerminalToolStatus(item.status);
}

/** What `neverRan` reads of a request. */
export type ItemRequest = Pick<TranscriptRequest, "state" | "decision"> & {
  request: Pick<AgentRequest, "itemId">;
};
/**
 * Whether a call that got no result never began: a request about it was not answered, or the answer was no. Any other
 * call may have taken effect.
 */
export function neverRan(requests: Iterable<ItemRequest>, itemId: string): boolean {
  for (const { request, state, decision } of requests)
    if (
      request.itemId === itemId &&
      (state !== "answered" || decision?.kind === "deny" || decision?.kind === "cancel")
    )
      return true;
  return false;
}

/** How the turn a session left open ends. */
interface TurnEnding {
  outcome: TurnOutcome;
  reason?: TurnEndReason;
  error?: string;
}

/** An engine that went away and whose session can go on. */
function lostEngine(b: TranscriptExit): boolean {
  return b.reason === "crashed" && b.resumable;
}

/** The ending of a session_exited: interrupted after a stop or an idle stop, failed with its message otherwise. */
function exitEnding(b: TranscriptExit): TurnEnding {
  if (b.reason === "stopped" || b.reason === "idle") return { outcome: "interrupted" };
  return {
    outcome: "failed",
    ...(lostEngine(b) ? { reason: "lost" } : {}),
    ...(b.message === undefined ? {} : { error: b.message }),
  };
}

/**
 * A backend or a manager may close the turn itself before it reports the crash, and one that knows no reason
 * writes a failure without a word. Such an end right before a resumable crash belongs to the crash.
 */
function blameCrash(d: Draft): void {
  const { lastTurn: turn } = d.rest;
  const last = d.order.at(-1);
  if (last?.type !== "turn_ended" || last.turnId !== turn?.turnId) return;
  if (turn.outcome !== "failed" || turn.reason !== undefined || turn.error !== undefined) return;
  const lost: TranscriptTurn = { ...turn, reason: "lost" };
  d.turns.set(turn.turnId, lost);
  d.rest.lastTurn = lost;
}

/**
 * What an ended session left open ends with it: no backend can answer its requests, finish its turn or
 * report its tools, a resumed session included. Each open request closes expired, the open turn ends as
 * `ending` says, and every tool item without a terminal status ends cancelled, and lost unless it never ran. A
 * backend that closes them itself first wins: the first close holds.
 */
function closeSession(d: Draft, ending: TurnEnding, seq: number, at: number): void {
  for (const [key, r] of d.requests)
    if (r.state === "open") d.requests.set(key, { ...r, state: "expired" });
  for (const [itemId, item] of d.items)
    if (unfinishedTool(item))
      d.items.set(itemId, {
        ...item,
        status: "cancelled",
        ...(neverRan(d.requests.values(), itemId) ? {} : { lost: true }),
      });
  const turnId = d.rest.openTurn;
  delete d.rest.openTurn;
  if (turnId === undefined) return;
  const held = d.turns.get(turnId);
  if (held?.outcome !== undefined) return;
  const turn: TranscriptTurn = { ...(held ?? { turnId, clientIds: [], seq, at }), ...ending };
  d.turns.set(turnId, turn);
  d.rest.lastTurn = turn;
  d.order.push({ type: "turn_ended", turnId });
}

function applyBody(d: Draft, b: AgentEventBody, seq: number, at: number): void {
  switch (b.type) {
    case "session_ready":
      // Within a session, session_ready repeats only for a new handle. The same handle again, with no
      // session_exited between, is a new session of it after the old one died without a word (a killed
      // process, a lost host): the old session ends failed, as if it had exited.
      if (d.rest.exit === undefined && d.rest.handle === b.handle)
        closeSession(d, { outcome: "failed", reason: "lost" }, seq, at);
      d.rest.handle = b.handle;
      d.rest.settings = b.settings;
      if (b.offers === undefined) delete d.rest.offers;
      else d.rest.offers = b.offers;
      delete d.rest.exit;
      return;
    case "settings":
      d.rest.settings = b.settings;
      if (b.pending === undefined) delete d.rest.pendingSettings;
      else d.rest.pendingSettings = b.pending;
      return;
    case "turn_started": {
      if (d.turns.has(b.turnId)) return;
      const turn: TranscriptTurn = { turnId: b.turnId, clientIds: b.clientIds, seq, at };
      d.turns.set(b.turnId, turn);
      d.rest.openTurn = b.turnId;
      d.rest.lastTurn = turn;
      for (const clientId of b.clientIds) {
        const itemId = d.byClientId.get(clientId);
        const item = itemId === undefined ? undefined : d.items.get(itemId);
        if (item === undefined) continue;
        const started = item.delivery === "delivered" || item.delivery === "queued";
        d.items.set(item.itemId, {
          ...item,
          ...(started ? { delivery: "started" } : {}),
          ...(item.turnId === undefined ? { turnId: b.turnId } : {}),
        });
      }
      return;
    }
    case "item_open": {
      const held = d.items.get(b.itemId);
      if (held?.opened === true) return; // the first open wins; a repeat changes nothing
      const item = held ?? itemFor(d, b.itemId, b.kind, seq, at);
      const text = item.text === "" ? (b.text ?? "") : item.text;
      d.items.set(b.itemId, { ...item, ...openFields(b, d), text });
      if (b.kind === "prompt" && b.clientId !== undefined) {
        const before = d.items.get(d.byClientId.get(b.clientId) ?? "");
        // A message that nobody read can be sent again, and then this one counts.
        if (before === undefined || before.delivery === "withdrawn")
          d.byClientId.set(b.clientId, b.itemId);
      }
      return;
    }
    case "item_delta": {
      const item = itemFor(d, b.itemId, deltaKind(b.channel), seq, at);
      if (item.final) return; // the final text stands
      const field =
        b.channel === "text" ? "text" : b.channel === "tool_input" ? "toolInput" : "toolOutput";
      d.items.set(b.itemId, { ...item, [field]: item[field] + b.text });
      return;
    }
    case "item_final": {
      if (b.lost && b.status !== "cancelled") {
        const cut = d.items.get(b.itemId);
        if (!cut?.lost || b.status === undefined) return;
        const { lost: _, ...found } = cut;
        const output = b.output === undefined ? {} : { output: b.output };
        d.items.set(b.itemId, { ...found, final: true, status: b.status, ...output });
        return;
      }
      const item = itemFor(d, b.itemId, b.tool === undefined ? "text" : "tool", seq, at);
      if (item.final) return;
      const status = nextStatus(item.status, b.status);
      // A prompt that waited belongs to the turn that read it.
      const reader = b.delivery === "steered" ? (item.turnId ?? d.rest.openTurn) : undefined;
      d.items.set(b.itemId, {
        ...item,
        final: true,
        ...(reader === undefined ? {} : { turnId: reader }),
        ...(b.text === undefined ? {} : { text: b.text }),
        ...(b.tool === undefined ? {} : { tool: b.tool }),
        ...(b.output === undefined ? {} : { output: b.output }),
        ...(status === undefined ? {} : { status }),
        ...(b.lost === undefined ? {} : { lost: b.lost }),
        ...(b.delivery === undefined ? {} : { delivery: b.delivery }),
      });
      return;
    }
    case "item_enrich": {
      const item = d.items.get(b.itemId);
      if (item === undefined) return; // enrich never creates an item
      d.items.set(b.itemId, { ...item, enrich: { ...item.enrich, ...b.data } });
      return;
    }
    case "tool_update": {
      const item = itemFor(d, b.itemId, "tool", seq, at);
      // A terminal status holds, and so does its output; a running item takes each update's output so far.
      if (item.status !== undefined && isTerminalToolStatus(item.status)) return;
      const status = nextStatus(item.status, b.status);
      d.items.set(b.itemId, {
        ...item,
        ...(status === undefined ? {} : { status }),
        ...(b.output === undefined || item.final ? {} : { output: b.output }),
      });
      return;
    }
    case "request_open": {
      const key = b.request.requestKey;
      if (d.requests.has(key)) return;
      d.requests.set(key, {
        request: b.request,
        seq,
        at,
        state: "open",
        ...(b.by === undefined ? {} : { unasked: true }),
        ...(d.rest.openTurn === undefined || b.request.subagent ? {} : { turnId: d.rest.openTurn }),
      });
      d.order.push({ type: "request", requestKey: key });
      return;
    }
    case "request_closed": {
      const held = d.requests.get(b.requestKey);
      if (held?.state !== "open") return; // unknown, or already closed: the first close wins
      d.requests.set(b.requestKey, {
        ...held,
        state: b.how,
        ...(b.decision === undefined ? {} : { decision: b.decision }),
        ...(b.by === undefined ? {} : { by: b.by }),
      });
      return;
    }
    case "notice":
      d.notices.push({
        seq,
        at,
        notice: b.notice,
        ...(d.rest.openTurn === undefined ? {} : { turnId: d.rest.openTurn }),
      });
      d.order.push({ type: "notice", seq });
      return;
    case "turn_ended": {
      const held = d.turns.get(b.turnId);
      if (held?.outcome !== undefined) return;
      const turn: TranscriptTurn = {
        ...(held ?? { turnId: b.turnId, clientIds: [], seq, at }),
        outcome: b.outcome,
        ...(b.reason === undefined ? {} : { reason: b.reason }),
        ...(b.error === undefined ? {} : { error: b.error }),
        ...(b.usage === undefined ? {} : { usage: b.usage }),
        ...(b.costUsd === undefined ? {} : { costUsd: b.costUsd }),
      };
      d.turns.set(b.turnId, turn);
      d.rest.lastTurn = turn;
      if (d.rest.openTurn === b.turnId) delete d.rest.openTurn;
      // A request of the turn that the backend left open can no longer be answered.
      for (const [key, r] of d.requests)
        if (r.state === "open" && r.turnId === b.turnId)
          d.requests.set(key, { ...r, state: "expired" });
      d.order.push({ type: "turn_ended", turnId: b.turnId });
      return;
    }
    case "session_exited": {
      const exit: TranscriptExit = {
        reason: b.reason,
        resumable: b.resumable,
        ...(b.message === undefined ? {} : { message: b.message }),
      };
      d.rest.exit = exit;
      if (lostEngine(exit)) blameCrash(d);
      closeSession(d, exitEnding(exit), seq, at);
      return;
    }
    default:
      assertNever(b);
  }
}

function phaseOf(d: Draft): Phase {
  if (d.rest.exit !== undefined) return d.rest.exit.resumable ? "dormant" : "failed";
  if (d.rest.handle === undefined) return "dormant";
  for (const r of d.requests.values()) if (r.state === "open" && !r.unasked) return "needs_input";
  return d.rest.openTurn === undefined ? "idle" : "working";
}

/** The fold bound to one registry. A row is read only through `registry.parseStoredBody`. */
export function createFold(
  registry: Pick<EventTypeRegistry<AgentEventSchemas>, "parseStoredBody">,
): (t: Transcript, rows: readonly LogRow<unknown>[]) => Transcript {
  return (t, rows) => {
    const { items, order, requests, turns, byClientId, notices, phase: _phase, ...rest } = t;
    const d: Draft = {
      items: new Map(items),
      order: [...order],
      requests: new Map(requests),
      turns: new Map(turns),
      byClientId: new Map(byClientId),
      notices: [...notices],
      rest: { ...rest },
    };
    let changed = false;
    for (const row of rows) {
      if (typeof row !== "object" || row === null) continue;
      const { seq, at, v, body } = row;
      if (!Number.isSafeInteger(seq) || seq <= d.rest.head) continue;
      changed = true;
      d.rest.head = seq;
      const parsed = registry.parseStoredBody(body, v);
      if (!parsed.ok) continue; // a foreign, tombstone, malformed or unreadable row: skipped
      applyBody(d, parsed.value, seq, typeof at === "number" ? at : 0);
    }
    if (!changed) return t; // nothing above head: the same transcript, so a screen can skip a render
    return {
      ...d.rest,
      items: d.items,
      order: d.order,
      requests: d.requests,
      turns: d.turns,
      byClientId: d.byClientId,
      notices: d.notices,
      phase: phaseOf(d),
    };
  };
}
