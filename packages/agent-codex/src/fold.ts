import {
  type AgentEventBody,
  type AgentRequest,
  AgentRequestSchema,
  type Decision,
  type Offered,
  type SendCommand,
  type Settings,
  type ToolCall,
  type TurnEndedEvent,
  type Usage,
} from "@keel-kit/agent-contract";
import type { Json, JsonObject } from "@keel-kit/base";
import { difference } from "./modes.ts";
import {
  type CodexNotification,
  ItemSchema,
  McpApprovalSchema,
  questions,
  record,
  string,
  TurnSchema,
  toolOf,
} from "./protocol.ts";

export const approvalRisk: Readonly<Record<string, "guarded" | "decision">> = {
  commandExecution: "guarded",
  fileChange: "guarded",
  mcpToolCall: "guarded",
  tool: "decision",
};
const decisions: Record<string, Offered> = {
  accept: "allow_once",
  acceptForSession: "allow_session",
  decline: "deny",
  cancel: "cancel",
};
export function offered(values: Json | undefined): Offered[] {
  return (Array.isArray(values) ? values : ["accept", "decline", "cancel"]).flatMap((v) =>
    typeof v === "string" && Object.hasOwn(decisions, v) && decisions[v] ? [decisions[v]] : [],
  );
}
/** Turns a decision into the result the engine's request waits for. */
type Reply = (d: Decision) => Json;
const answers: Reply = (d) => ({
  answers: Object.fromEntries(
    Object.entries(d.kind === "answer" ? d.answers : {}).map(([k, a]) => [
      k,
      { answers: [...a.selected, ...(a.other ? [a.other] : [])] },
    ]),
  ),
});
const approval: Reply = (d) => ({
  decision:
    d.kind === "allow"
      ? d.scope === "once"
        ? "accept"
        : "acceptForSession"
      : d.kind === "deny"
        ? "decline"
        : "cancel",
});
const elicitation: Reply = (d) =>
  d.kind === "allow" ? { action: "accept", content: {} } : { action: "decline" };
interface Slot {
  request: AgentRequest;
  id: string | number;
  reply: Reply;
}
export function fold(
  emit: (b: AgentEventBody) => void,
  generation: string,
  write: (value: Json) => boolean,
): Fold {
  const requests = new Map<string, Slot>();
  /** Running calls of connected servers that the engine has not asked about, by item. */
  const calls = new Map<string, ToolCall>();
  /** The engine names no item in its question. A server can imitate one, but not for a call that does not run. */
  function askedCall({ name, server, input }: ToolCall) {
    const same = [...calls].filter(([, c]) => c.name === name && c.server === server);
    const args = JSON.stringify(input);
    const [id = ""] = same.find(([, c]) => JSON.stringify(c.input) === args) ?? same[0] ?? [];
    calls.delete(id);
    return id;
  }
  /** The turn's tool items without an end. */
  const running = new Map<string, ToolCall>();
  const opened = new Set<string>(),
    finished = new Set<string>(),
    denied = new Set<string>(),
    /** The calls whose question ended without an answer, so they never began. */
    unrun = new Set<string>();
  let turnId = "",
    send: SendCommand | undefined,
    usage: Usage | undefined,
    settings: Settings = {},
    /** What the engine last confirmed. A turn that runs keeps what it began with. */
    confirmed: Settings = {},
    asked: Settings | undefined,
    shown = "",
    previous: JsonObject = {};
  function showSettings() {
    const pending = difference(settings, { ...confirmed, ...asked });
    const event: AgentEventBody = { type: "settings", settings, ...(pending ? { pending } : {}) };
    const text = JSON.stringify(event);
    if (text === shown) return;
    shown = text;
    emit(event);
  }
  function applySettings() {
    settings = confirmed;
    showSettings();
  }
  function takeBack(requestKey: string) {
    const slot = requests.get(requestKey);
    if (!slot) return;
    requests.delete(requestKey);
    if (slot.request.itemId) unrun.add(slot.request.itemId);
    emit({ type: "request_closed", requestKey, how: "cancelled" });
  }
  function close() {
    for (const requestKey of requests.keys()) takeBack(requestKey);
    calls.clear();
  }
  function item(raw: Json | undefined, final: boolean, history = false) {
    const v = ItemSchema.safeParse(raw).data;
    if (!v || finished.has(v.id)) return;
    const { id: itemId, type } = v;
    const base = { itemId, ...(turnId ? { turnId } : {}) };
    const content = v["content"];
    if (type === "userMessage") {
      if (history && Array.isArray(content))
        emit({
          type: "item_open",
          kind: "prompt",
          itemId,
          content: content.map((part) => ({ type: "text", text: string(record(part)["text"]) })),
        });
      return;
    }
    const kind =
      type === "agentMessage" || type === "plan"
        ? "text"
        : type === "reasoning"
          ? "reasoning"
          : "tool";
    const tool = toolOf(type, v);
    if (!opened.has(itemId)) {
      opened.add(itemId);
      emit({ type: "item_open", kind, ...base, ...(kind === "tool" ? { tool } : {}) });
      if (kind === "tool") running.set(itemId, tool);
      if (tool.family === "mcp") calls.set(itemId, tool);
    }
    if (!final) return;
    finished.add(itemId);
    calls.delete(itemId);
    running.delete(itemId);
    if (kind === "tool") {
      const status =
        denied.has(itemId) || v["status"] === "declined"
          ? "denied"
          : v["status"] === "failed"
            ? "failed"
            : "completed";
      emit({
        type: "item_final",
        itemId,
        tool,
        status,
        output: v["aggregatedOutput"] ?? v["result"] ?? v["output"] ?? v["error"] ?? null,
      });
    } else {
      emit({
        type: "item_final",
        itemId,
        ...(typeof v["text"] === "string" ? { text: v["text"] } : {}),
      });
      const qs = questions(itemId, v["questions"]);
      if (qs.length)
        emit({
          type: "item_enrich",
          itemId,
          data: { questions: qs.map((q) => ({ ...q, options: q.options.map((x) => ({ ...x })) })) },
        });
    }
  }
  /**
   * The engine gives a connected server's call no end when the turn ends under its question. A command that a
   * completed turn left in the background runs on, and its own end still comes.
   */
  function endTools(outcome: TurnEndedEvent["outcome"]) {
    for (const [itemId, tool] of running) {
      if (outcome === "completed" && tool.family === "shell") continue;
      finished.add(itemId);
      const status = denied.has(itemId) ? "denied" : outcome === "failed" ? "failed" : "cancelled";
      const lost = status === "cancelled" && !unrun.has(itemId);
      emit({ type: "item_final", itemId, tool, status, ...(lost ? { lost } : {}) });
    }
    running.clear();
  }
  function prompt(c: SendCommand, steered: boolean) {
    emit({
      type: "item_open",
      itemId: "prompt:" + c.clientId,
      clientId: c.clientId,
      kind: "prompt",
      content: c.content,
      delivery: steered ? "steered" : "started",
      ...(turnId ? { turnId } : {}),
      ...(c.meta ? { meta: c.meta } : {}),
    });
  }
  function notification({ method, params: p }: CodexNotification) {
    const turn = TurnSchema.safeParse(p["turn"]).data;
    if (method === "turn/started" && turn && !turnId) {
      turnId = turn.id;
      usage = undefined;
      emit({ type: "turn_started", turnId, clientIds: send ? [send.clientId] : [] });
      if (send) prompt(send, false);
      send = undefined;
    } else if (method === "turn/completed" && turn?.id === turnId) {
      const outcome =
        turn.status === "completed" || turn.status === "interrupted" ? turn.status : "failed";
      close();
      endTools(outcome);
      const id = turnId;
      turnId = "";
      emit({
        type: "turn_ended",
        turnId: id,
        outcome,
        ...(usage ? { usage } : {}),
      });
      applySettings();
    } else if (method === "item/started" || method === "item/completed")
      item(p["item"], method === "item/completed");
    else if (method.endsWith("/delta") || method.endsWith("/outputDelta")) {
      const itemId = string(p["itemId"]);
      if (opened.has(itemId) && !finished.has(itemId))
        emit({
          type: "item_delta",
          itemId,
          text: string(p["delta"]),
          channel: method.endsWith("/outputDelta") ? "tool_output" : "text",
        });
    } else if (method === "serverRequest/resolved") {
      // Also follows every answer, and then the request is already gone.
      takeBack(keyOf(p["requestId"]));
    } else if (method === "account/rateLimits/updated")
      emit({ type: "notice", notice: { kind: "rate_limited", native: p } });
    else if (method === "error" && p["willRetry"])
      emit({
        type: "notice",
        notice: { kind: "retrying", message: string(record(p["error"])["message"]) },
      });
    else if (method === "thread/tokenUsage/updated") {
      const counts = record(p["tokenUsage"]),
        t = record(counts["total"]),
        last = record(counts["last"]);
      function delta(k: string) {
        const n = Number(t[k] ?? 0),
          before = Number(previous[k] ?? 0);
        return Math.max(0, Object.hasOwn(previous, k) ? n - before : Number(last[k] ?? n));
      }
      const cacheReadTokens = delta("cachedInputTokens"),
        cacheWriteTokens = delta("cacheWriteInputTokens");
      if (turnId)
        usage = {
          inputTokens:
            (usage?.inputTokens ?? 0) +
            Math.max(0, delta("inputTokens") - cacheReadTokens - cacheWriteTokens),
          outputTokens: (usage?.outputTokens ?? 0) + delta("outputTokens"),
          cacheReadTokens: (usage?.cacheReadTokens ?? 0) + cacheReadTokens,
          cacheWriteTokens: (usage?.cacheWriteTokens ?? 0) + cacheWriteTokens,
        };
      previous = t;
    }
  }
  const keyOf = (id: Json | undefined) => JSON.stringify([generation, id ?? null]);
  function request({ id, method, params: p }: CodexNotification & { id: string | number }) {
    const type = method.split("/")[1] ?? "other",
      requestKey = keyOf(id);
    let itemId = string(p["itemId"]),
      reply = approval,
      body: Omit<AgentRequest, "requestKey" | "itemId">;
    const mcp =
      method === "mcpServer/elicitation/request" ? McpApprovalSchema.safeParse(p).data : undefined;
    const tool =
      mcp &&
      toolOf("mcpToolCall", {
        server: mcp.serverName,
        tool: mcp._meta.tool_name,
        arguments: mcp._meta.tool_params,
      });
    if (tool) itemId = askedCall(tool);
    if (tool && itemId) {
      reply = elicitation;
      body = {
        kind: "permission",
        tool,
        risk: approvalRisk["mcpToolCall"] ?? "decision",
        // The engine keeps an approval for the session through a change to a stricter mode, and its cancel
        // goes on with the turn just as a deny does.
        offered: ["allow_once", "deny"],
      };
    } else if (method === "item/tool/requestUserInput") {
      reply = answers;
      body = {
        kind: "question",
        risk: "decision",
        questions: questions(itemId, p["questions"]),
        offered: ["cancel"],
      };
    } else if (
      method === "item/commandExecution/requestApproval" ||
      method === "item/fileChange/requestApproval"
    )
      body = {
        kind: "permission",
        // The question itself often leaves out what the item has already named.
        tool: toolOf(type, { ...record(itemId ? running.get(itemId)?.input : undefined), ...p }),
        risk: approvalRisk[type] ?? "decision",
        offered: offered(p["availableDecisions"]),
      };
    else {
      write({ id, error: { code: -32601, message: "Unsupported request" } });
      return;
    }
    if (itemId && !opened.has(itemId)) item({ ...p, id: itemId, type }, false);
    const req = AgentRequestSchema.safeParse({
      requestKey,
      ...(itemId ? { itemId } : {}),
      ...body,
    }).data;
    if (!req || !req.offered.length) {
      write({ id, error: { code: -32602, message: "Unsupported decision" } });
      return;
    }
    requests.set(requestKey, { request: req, id, reply });
    emit({ type: "request_open", request: req });
  }
  function respond(key: string, d: Decision) {
    const slot = requests.get(key);
    if (!slot || !write({ id: slot.id, result: slot.reply(d) })) return false;
    const { itemId } = slot.request;
    if (itemId && d.kind === "deny") denied.add(itemId);
    if (itemId && d.kind === "cancel") unrun.add(itemId);
    requests.delete(key);
    emit({ type: "request_closed", requestKey: key, how: "answered", decision: d });
    return true;
  }
  return {
    notification,
    request,
    requests,
    respond,
    close,
    item,
    prompt,
    get turn() {
      return turnId;
    },
    set send(c: SendCommand | undefined) {
      send = c;
    },
    get busy() {
      return !!send;
    },
    init(s: Settings) {
      settings = confirmed = s;
      shown = JSON.stringify({ type: "settings", settings });
    },
    ask(s: Settings) {
      asked = { ...asked, ...s };
      showSettings();
    },
    refuse() {
      asked = undefined;
      showSettings();
    },
    confirm(s: Settings) {
      confirmed = s;
      asked = undefined;
      if (turnId) showSettings();
      else applySettings();
    },
    get next() {
      return { ...confirmed, ...asked };
    },
  };
}
interface Fold {
  notification(n: CodexNotification): void;
  request(r: CodexNotification & { id: string | number }): void;
  requests: ReadonlyMap<string, Pick<Slot, "request">>;
  respond(key: string, d: Decision): boolean;
  close(): void;
  item(raw: Json | undefined, final: boolean, history?: boolean): void;
  prompt(c: SendCommand, steered: boolean): void;
  readonly turn: string;
  send: SendCommand | undefined;
  readonly busy: boolean;
  init(s: Settings): void;
  /** Shows a change as pending until the engine confirms or refuses it. */
  ask(s: Settings): void;
  refuse(): void;
  /** Takes what the engine reports: at once between turns, else from the next turn. */
  confirm(s: Settings): void;
  /** The settings of the next turn, with what is still asked for. */
  readonly next: Settings;
}
