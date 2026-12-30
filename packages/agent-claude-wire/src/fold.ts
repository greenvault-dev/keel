import type {
  AgentRequest,
  Decision,
  AgentEventBody as Event,
  ItemOpenEvent,
  Part,
  ToolCall,
  TurnEndedEvent,
  Usage,
} from "@keel-kit/agent-contract";
import type { IdSource, Json, JsonObject } from "@keel-kit/base";
import { createRedactor } from "@keel-kit/log/redact";
import { type ClaudeFrame, record, requestFromCanUseTool, string, toolCall } from "./vocabulary.ts";

export interface ClaudeFold {
  begin(): Event[];
  /** A message the engine gets now. One that was held is open already. */
  noteSend(clientId: string, content: readonly Part[], meta?: Record<string, Json>): Event[];
  /** A message that waits until the engine can take it. */
  hold(clientId: string, content: readonly Part[], meta?: Record<string, Json>): Event[];
  /** Gives back a held message, or all of them. */
  withdraw(clientId?: string): Event[];
  push(frame: ClaudeFrame): Event[];
  /** Record an outbound answer. The engine may never echo it. A subagent's answer sets it to work again. */
  answered(requestKey: string, decision: Decision): Event[];
  /** `lost`: the engine went away and its session can go on. */
  settle(reason: "exited" | "lost" | "interrupted"): Event[];
}
interface Block {
  kind: "text" | "reasoning" | "tool";
  text: string;
  sent: string;
  tool?: ToolCall;
  /** Of a subagent, which can go on when the answer has ended. */
  subagent: boolean;
}
function count(v: Json | undefined): v is number {
  return typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
}
function usage(value: Json | undefined): Usage {
  const source = record(value);
  const totals: Usage = {};
  for (const [key, field] of [
    ["input_tokens", "inputTokens"],
    ["output_tokens", "outputTokens"],
    ["cache_read_input_tokens", "cacheReadTokens"],
    ["cache_creation_input_tokens", "cacheWriteTokens"],
    ["context_tokens", "contextTokens"],
  ] as const) {
    const n = source[key];
    if (count(n)) totals[field] = n;
  }
  return totals;
}

/** The results that say that a limit of the app ended the answer. */
const LIMIT_RESULTS: ReadonlySet<unknown> = new Set(["error_max_turns", "error_max_budget_usd"]);

export function isClaudeIdle(f: ClaudeFrame): boolean {
  const sub = f["subtype"];
  return (
    !f["parent_tool_use_id"] &&
    f.type === "system" &&
    ((sub === "session_state_changed" && f["state"] === "idle") ||
      sub === "idle" ||
      sub === "session_idle" ||
      f["status"] === "idle")
  );
}
const promptItem = (
  clientId: string,
  content: readonly Part[],
  meta?: Record<string, Json>,
): ItemOpenEvent => ({
  type: "item_open",
  itemId: "prompt:" + clientId,
  kind: "prompt",
  clientId,
  content,
  ...(meta ? { meta } : {}),
});
export function createClaudeFold(o: {
  idleGatedTurns: boolean;
  ids: IdSource;
  redact?: (text: string) => string;
}): ClaudeFold {
  const redactor = createRedactor();
  const redact = o.redact ?? ((text: string) => redactor.text(text));
  const streams = new Map<string, string>();
  const envelopes = new Set<string>();
  const nextBlock = new Map<string, number>();
  let lastCost = 0;
  const latestBlock = new Map<string, string>();
  const tools = new Map<string, string>();
  const blocks = new Map<string, Block>();
  const finished = new Set<string>();
  const prompts: ItemOpenEvent[] = [];
  const sends: string[] = [];
  const held = new Set<string>();
  const requested = new Map<string, string>();
  const denied = new Set<string>();
  /** The calls whose question ended without an answer, so they never began. */
  const unrun = new Set<string>();
  /** The open requests, each with whether a subagent asks. */
  const requests = new Map<string, boolean>();
  const seenRequests = new Set<string>();
  let handle: string | undefined;
  let turnId: string | undefined;
  let result: TurnEndedEvent | undefined;

  function start(events: Event[]): string {
    if (!turnId) {
      turnId = o.ids.next();
      events.push({ type: "turn_started", turnId, clientIds: sends.splice(0) });
    }
    return turnId;
  }
  function closeRequest(key: string, decision?: Decision): Event[] {
    const target = requested.get(key);
    if (target && decision?.kind === "deny") denied.add(target);
    if (target && (!decision || decision.kind === "cancel")) unrun.add(target);
    requested.delete(key);
    if (!requests.delete(key)) return [];
    return [
      {
        type: "request_closed",
        requestKey: key,
        how: decision ? "answered" : "cancelled",
        ...(decision ? { decision } : {}),
      },
    ];
  }
  /** With `goesOn` the process lives on, and with it the subagents, their calls and their questions. */
  function end(
    events: Event[],
    { outcome, reason }: Pick<TurnEndedEvent, "outcome" | "reason">,
    goesOn = false,
  ): void {
    for (const [key, subagent] of requests)
      if (!(goesOn && subagent)) events.push(...closeRequest(key));
    for (const [itemId, b] of blocks) {
      if (goesOn && b.subagent) continue;
      if (b.tool) {
        const cut = outcome !== "failed" || reason === "lost";
        const status = denied.delete(itemId) ? "denied" : cut ? "cancelled" : "failed";
        const lost = status === "cancelled" && !unrun.has(itemId);
        events.push({
          type: "item_final",
          itemId,
          tool: b.tool,
          status,
          ...(lost ? { lost } : {}),
        });
      } else events.push({ type: "item_final", itemId, text: redact(b.text) });
      finished.add(itemId);
      blocks.delete(itemId);
    }
    // What tells the blocks apart stays for as long as a subagent still has some open.
    if (!blocks.size) {
      streams.clear();
      latestBlock.clear();
      nextBlock.clear();
      tools.clear();
    }
    if (result?.costUsd !== undefined) lastCost += result.costUsd;
    if (turnId)
      events.push(result ?? { type: "turn_ended", turnId, outcome, ...(reason ? { reason } : {}) });
    turnId = undefined;
    result = undefined;
  }
  function open(
    events: Event[],
    itemId: string,
    content: JsonObject,
    parent: string,
  ): Block | undefined {
    if (finished.has(itemId)) return undefined;
    const existing = blocks.get(itemId);
    if (existing) return existing;
    const type = content["type"];
    const kind =
      type === "thinking" || type === "redacted_thinking"
        ? "reasoning"
        : type === "tool_use" || type === "server_tool_use"
          ? "tool"
          : "text";
    const block: Block = { kind, text: "", sent: "", subagent: parent !== "" };
    if (kind === "tool") {
      const id = string(content["id"]);
      if (id) tools.set(id, itemId);
      block.tool = toolCall(string(content["name"]) ?? "unknown", content["input"] ?? {});
    }
    const parentId = tools.get(parent);
    events.push({
      type: "item_open",
      itemId,
      kind,
      turnId: start(events),
      ...(parentId ? { parentId } : {}),
      ...(block.tool ? { tool: block.tool } : {}),
    });
    blocks.set(itemId, block);
    return block;
  }
  function delta(events: Event[], itemId: string, b: Block, text: string): void {
    b.text += text;
    // Redact before slicing. Only publish complete words so credentials split across
    // chunks are checked together. The authoritative final replaces every delta.
    if (!/\s/u.test(text)) return;
    const visible = redact(b.text);
    let boundary = visible.length;
    while (boundary > 0 && !/\s/u.test(visible.charAt(boundary - 1))) boundary--;
    const safe = visible.slice(0, boundary);
    if (!safe.startsWith(b.sent)) return;
    const chunk = safe.slice(b.sent.length);
    b.sent = safe;
    if (chunk)
      events.push({
        type: "item_delta",
        itemId,
        channel: b.tool ? "tool_input" : "text",
        text: chunk,
      });
  }
  function stream(events: Event[], e: JsonObject, parent: string): void {
    const type = e["type"];
    const id = string(record(e["message"])["id"]);
    if (type === "message_start" && id) {
      streams.set(parent, id);
      start(events);
      return;
    }
    const message = streams.get(parent),
      index = e["index"];
    if (!message || !count(index)) return;
    const itemId = message + "#" + index;
    if (type === "content_block_start") {
      const content = record(e["content_block"]);
      latestBlock.set(message, itemId);
      nextBlock.set(message, index + 1);
      const b = open(events, itemId, content, parent);
      if (b) b.text = string(content["text"] ?? content["thinking"]) ?? "";
    }
    if (type === "content_block_delta") {
      const d = record(e["delta"]);
      const text = string(d["text"] ?? d["thinking"] ?? d["partial_json"]);
      const b = blocks.get(itemId);
      if (b && text) delta(events, itemId, b, text);
    }
  }
  function assistant(events: Event[], frame: JsonObject, parent: string): void {
    const message = record(frame["message"]);
    const uuid = string(frame["uuid"]);
    if (uuid && envelopes.has(uuid)) return;
    if (uuid) envelopes.add(uuid);
    const id = string(message["id"]),
      content = message["content"];
    if (!id || !Array.isArray(content)) return;
    for (const [i, raw] of content.entries()) {
      const c = record(raw);
      const nativeId = string(c["id"]);
      // The streaming CLI may emit each assistant block in a singleton envelope.
      const current = content.length === 1 ? latestBlock.get(id) : undefined;
      // Without partial frames the SDK sends distinct envelopes sharing a message id.
      const index = uuid && content.length === 1 ? (nextBlock.get(id) ?? 0) : i;
      const itemId = (nativeId ? tools.get(nativeId) : undefined) ?? current ?? id + "#" + index;
      if (!current && uuid) nextBlock.set(id, index + 1);
      latestBlock.delete(id);
      const b = open(events, itemId, c, parent);
      if (!b) continue;
      if (b.tool) {
        b.tool = toolCall(b.tool.name, c["input"] ?? b.tool.input);
        events.push({ type: "tool_update", itemId, status: "running" });
      } else {
        const rawText = c["text"] ?? c["thinking"];
        const text = redact(typeof rawText === "string" ? rawText : b.text);
        events.push({ type: "item_final", itemId, text });
        finished.add(itemId);
        blocks.delete(itemId);
      }
    }
  }
  function toolResults(events: Event[], content: Json | undefined): void {
    if (!Array.isArray(content)) return;
    for (const raw of content) {
      const c = record(raw);
      const itemId = tools.get(string(c["tool_use_id"]) ?? "");
      if (!itemId) continue;
      const b = blocks.get(itemId);
      if (!b?.tool) continue;
      events.push({
        type: "item_final",
        itemId,
        tool: b.tool,
        status: denied.delete(itemId) ? "denied" : c["is_error"] === true ? "failed" : "completed",
        output: c["content"] ?? null,
      });
      finished.add(itemId);
      blocks.delete(itemId);
    }
  }
  function request(events: Event[], f: ClaudeFrame): void {
    const key = string(f["request_id"]),
      r = record(f["request"]);
    if (!key || seenRequests.has(key) || r["subtype"] !== "can_use_tool") return;
    let req: AgentRequest;
    try {
      req = requestFromCanUseTool({
        ...f,
        type: "control_request",
        request_id: key,
        request: { ...r, subtype: "can_use_tool" },
      });
    } catch {
      events.push({ type: "notice", notice: { kind: "safety", message: "Invalid tool request" } });
      return;
    }
    start(events);
    seenRequests.add(key);
    requests.set(key, req.subagent === true);
    const itemId = tools.get(string(r["tool_use_id"]) ?? "");
    if (itemId) {
      req.itemId = itemId;
      requested.set(key, itemId);
    }
    events.push({ type: "request_open", request: req });
  }
  return {
    begin() {
      const events: Event[] = [];
      start(events);
      return events;
    },
    noteSend(clientId, content, meta) {
      sends.push(clientId);
      if (held.delete(clientId)) return [];
      const prompt = promptItem(clientId, content, meta);
      if (handle) return [prompt];
      prompts.push(prompt);
      return [];
    },
    hold(clientId, content, meta) {
      held.add(clientId);
      return [{ ...promptItem(clientId, content, meta), delivery: "queued" }];
    },
    withdraw(clientId) {
      return [...held].flatMap((id): Event[] => {
        if (clientId !== undefined && id !== clientId) return [];
        held.delete(id);
        return [{ type: "item_final", itemId: "prompt:" + id, delivery: "withdrawn" }];
      });
    },
    answered(key, decision) {
      const events: Event[] = [];
      if (requests.get(key)) start(events);
      events.push(...closeRequest(key, decision));
      return events;
    },
    push(f) {
      const events: Event[] = [];
      const sub = f["subtype"] ?? f.type;
      const parent = string(f["parent_tool_use_id"]) ?? "";
      if (f.type === "rate_limit_event" && record(f["rate_limit_info"])["status"] === "allowed")
        return events;
      if (sub === "api_retry" || sub === "session_writes_lost" || f.type === "rate_limit_event") {
        const message = string(f["message"] ?? f["error"]);
        const delay = f["retry_delay_ms"];
        return [
          {
            type: "notice",
            notice: {
              kind:
                sub === "api_retry"
                  ? "retrying"
                  : sub === "session_writes_lost"
                    ? "storage_loss"
                    : "rate_limited",
              native: f,
              ...(message ? { message: redact(message) } : {}),
              ...(count(delay) ? { retryAfterMs: delay } : {}),
            },
          },
        ];
      }
      if (f.type === "system" && sub === "init") {
        const next = string(f["session_id"]);
        if (next && next !== handle) {
          if (handle && !o.idleGatedTurns) end(events, { outcome: "interrupted" });
          if (handle) lastCost = 0;
          handle = next;
          const model = string(f["model"]),
            mode = string(f["permissionMode"]);
          events.push(
            {
              type: "session_ready",
              handle,
              settings: { ...(model ? { model } : {}), ...(mode ? { mode } : {}) },
            },
            ...prompts.splice(0),
          );
        }
        return events;
      }
      if (!handle) return events;
      switch (f.type) {
        case "stream_event":
          stream(events, record(f["event"]), parent);
          break;
        case "assistant":
          assistant(events, f, parent);
          break;
        case "user":
          toolResults(events, record(f["message"])["content"]);
          break;
        case "control_request":
          request(events, f);
          break;
        case "control_cancel_request":
          return closeRequest(string(f["request_id"]) ?? "");
        case "control_response":
          return closeRequest(string(record(f["response"])["request_id"]) ?? "");
        case "result": {
          if (parent || (!turnId && !sends.length)) break;
          const failed = f["is_error"] === true || sub !== "success";
          const error =
            string(f["result"]) ??
            (Array.isArray(f["errors"])
              ? f["errors"].filter((x) => typeof x === "string").join("\n")
              : undefined);
          const cost = f["total_cost_usd"];
          if (typeof cost === "number" && cost < lastCost) lastCost = 0;
          result = {
            type: "turn_ended",
            turnId: start(events),
            outcome: failed ? "failed" : "completed",
            ...(LIMIT_RESULTS.has(sub) ? { reason: "limit" } : {}),
            ...(failed && error ? { error: redact(error) } : {}),
            ...(typeof cost === "number" && cost >= 0 ? { costUsd: cost - lastCost } : {}),
            ...(f["usage"] ? { usage: usage(f["usage"]) } : {}),
          };
          if (!o.idleGatedTurns) end(events, result, true);
          break;
        }
        default:
          if (result && isClaudeIdle(f)) end(events, result);
      }
      return events;
    },
    settle(reason) {
      const events: Event[] = [];
      result = undefined;
      end(events, {
        outcome: reason === "interrupted" ? "interrupted" : "failed",
        ...(reason === "lost" ? { reason } : {}),
      });
      for (const clientId of sends.splice(0))
        if (handle)
          events.push({ type: "item_final", itemId: "prompt:" + clientId, delivery: "failed" });
      prompts.length = 0;
      return events;
    },
  };
}
