// Golden fold tests: each case folds a small log and checks the transcript it yields.
import type { Json } from "@keel-kit/base";
import { defineEventTypes } from "@keel-kit/event-log";
import type { LogRow } from "@keel-kit/event-log/feed";
import { describe, expect, it } from "vitest";
import { createFold } from "../src/fold.ts";
import { AGENT_EVENT_SCHEMAS, type AgentEventBody } from "../src/index.ts";
import { applyEvents, emptyTranscript, endingOf, type Transcript } from "../src/transcript.ts";

/** Rows numbered from 1, one per body, all at version 1. */
function rows(bodies: readonly unknown[], from = 1): LogRow<unknown>[] {
  return bodies.map((body, i) => ({ seq: from + i, at: 1000 + from + i, v: 1, body }));
}
function fold(bodies: readonly unknown[]): Transcript {
  return applyEvents(emptyTranscript(), rows(bodies));
}

const ready: AgentEventBody = { type: "session_ready", handle: "h-1", settings: { model: "m1" } };
const turn: AgentEventBody = { type: "turn_started", turnId: "t1", clientIds: ["c1"] };
const prompt: AgentEventBody = {
  type: "item_open",
  itemId: "p1",
  kind: "prompt",
  clientId: "c1",
  content: [{ type: "text", text: "hello" }],
  meta: { askId: "a1", nested: { list: [1, "two", null] } },
};
const textOpen: AgentEventBody = { type: "item_open", itemId: "x1", kind: "text", turnId: "t1" };
const toolOpen: AgentEventBody = {
  type: "item_open",
  itemId: "k1",
  kind: "tool",
  turnId: "t1",
  tool: { name: "shell", family: "shell", input: {} },
};
const delta = (text: string, itemId = "x1"): AgentEventBody => ({
  type: "item_delta",
  itemId,
  channel: "text",
  text,
});
const update = (status: "running" | "completed" | "failed", output: Json): AgentEventBody => ({
  type: "tool_update",
  itemId: "k1",
  status,
  output,
});
const ended: AgentEventBody = { type: "turn_ended", turnId: "t1", outcome: "completed" };

describe("applyEvents goldens", () => {
  it("a plain turn: prompt meta verbatim, text, phase back to idle", () => {
    const t = fold([ready, prompt, turn, textOpen, delta("Hel"), delta("lo"), ended]);
    const p = t.items.get("p1");
    expect(p?.meta).toEqual(prompt.type === "item_open" ? prompt.meta : undefined);
    expect(p?.content).toEqual([{ type: "text", text: "hello" }]);
    expect(p?.delivery).toBe("started");
    expect(p?.turnId).toBe("t1");
    expect(t.byClientId.get("c1")).toBe("p1");
    expect(t.items.get("x1")?.text).toBe("Hello");
    expect(t.order).toEqual([
      { type: "item", itemId: "p1" },
      { type: "item", itemId: "x1" },
      { type: "turn_ended", turnId: "t1" },
    ]);
    expect(t.phase).toBe("idle");
    expect(t.lastTurn?.outcome).toBe("completed");
    expect(t.head).toBe(7);
  });

  it("idempotent open: a repeated item_open changes nothing and keeps the position", () => {
    const again: AgentEventBody = {
      ...toolOpen,
      tool: { name: "other", family: "other", input: 1 },
    };
    const t = fold([ready, turn, toolOpen, textOpen, again]);
    expect(t.items.get("k1")?.tool?.name).toBe("shell");
    expect(t.order.map((e) => (e.type === "item" ? e.itemId : e.type))).toEqual(["k1", "x1"]);
  });

  it("a delta before its open seats the item; the open then fills it in place", () => {
    const t = fold([
      ready,
      turn,
      delta("a", "x2"),
      textOpen,
      { ...textOpen, itemId: "x2", parentId: "k1" },
    ]);
    expect(t.order.map((e) => (e.type === "item" ? e.itemId : e.type))).toEqual(["x2", "x1"]);
    expect(t.items.get("x2")).toMatchObject({ opened: true, parentId: "k1", text: "a", seq: 3 });
  });

  it("a final supersedes the deltas, and a delta after it changes nothing", () => {
    const final: AgentEventBody = { type: "item_final", itemId: "x1", text: "Hello, world" };
    const t = fold([ready, turn, textOpen, delta("Hel"), delta("lo"), final, delta(" again")]);
    expect(t.items.get("x1")).toMatchObject({ text: "Hello, world", final: true });
  });

  it("enrich never replaces content and never creates an item", () => {
    const enrich: AgentEventBody = {
      type: "item_enrich",
      itemId: "x1",
      data: { text: "overwritten?", title: "Greeting" },
    };
    const stray: AgentEventBody = { type: "item_enrich", itemId: "nope", data: { a: 1 } };
    const t = fold([ready, turn, textOpen, delta("Hi"), enrich, stray]);
    expect(t.items.get("x1")).toMatchObject({
      text: "Hi",
      enrich: { text: "overwritten?", title: "Greeting" },
    });
    expect(t.items.has("nope")).toBe(false);
  });

  it("a terminal tool status never regresses, nor does its output", () => {
    const t = fold([
      ready,
      turn,
      toolOpen,
      update("running", "partial"),
      update("completed", "done"),
      update("running", "again"),
      update("failed", "late"),
      { type: "item_final", itemId: "k1", status: "running" },
    ]);
    expect(t.items.get("k1")).toMatchObject({ status: "completed", output: "done", final: true });
  });

  it("a running tool takes each update's output so far", () => {
    const t = fold([
      ready,
      turn,
      toolOpen,
      update("running", "line1"),
      update("running", "line1\nline2"),
    ]);
    expect(t.items.get("k1")).toMatchObject({ status: "running", output: "line1\nline2" });
  });

  it.each<[string, readonly AgentEventBody[]]>([
    ["the prompt opens first", [ready, prompt, turn]],
    ["the turn starts first", [ready, turn, prompt]],
  ])("a prompt belongs to the turn that consumed it when %s", (_, log) => {
    const t = fold(log);
    expect(t.items.get("p1")).toMatchObject({ delivery: "started", turnId: "t1" });
  });

  it("a notice after turn_ended does not reopen the turn", () => {
    const n: AgentEventBody = { type: "notice", notice: { kind: "retrying", retryAfterMs: 500 } };
    const t = fold([ready, turn, ended, n]);
    expect(t.phase).toBe("idle");
    expect(t.openTurn).toBeUndefined();
    expect(t.notices).toEqual([
      { seq: 4, at: 1004, notice: { kind: "retrying", retryAfterMs: 500 } },
    ]);
    expect(t.order.at(-1)).toEqual({ type: "notice", seq: 4 });
  });

  it("folds over seq gaps and ignores old or repeated seqs", () => {
    const first = applyEvents(emptyTranscript(), [
      { seq: 3, at: 1, v: 1, body: ready },
      { seq: 9, at: 2, v: 1, body: turn },
    ]);
    expect(first.head).toBe(9);
    const next = applyEvents(first, [
      { seq: 9, at: 3, v: 1, body: ended },
      { seq: 4, at: 3, v: 1, body: ended },
      { seq: 12, at: 4, v: 1, body: textOpen },
    ]);
    expect(next.phase).toBe("working");
    expect(next.items.has("x1")).toBe(true);
    expect(next.head).toBe(12);
  });

  it.each<[string, unknown]>([
    ["a tombstone", { type: "log.removed", key: "x1/text" }],
    ["an ask row", { type: "ask.posted", askId: "a" }],
    ["a ui row", { type: "ui.request", id: "u" }],
    ["a proposal row", { type: "proposal.opened" }],
    ["an app row", { type: "app.list_changed" }],
    ["an unknown bare type", { type: "summary" }],
    ["a malformed agent body", { type: "item_open", itemId: "" }],
    ["a body without type", { itemId: "x" }],
    ["a string body", "item_open"],
    ["a null body", null],
  ])("skips %s and still advances head", (_name, body) => {
    const t = applyEvents(fold([ready]), [{ seq: 2, at: 0, v: 1, body }]);
    expect(t.head).toBe(2);
    expect(t.items.size).toBe(0);
    expect(t.order).toEqual([]);
    expect(t.phase).toBe("idle");
  });

  it("skips rows of a version the registry cannot read", () => {
    const t = applyEvents(fold([ready]), [
      { seq: 2, at: 0, v: 0, body: textOpen },
      { seq: 3, at: 0, v: 2, body: textOpen },
    ]);
    expect(t.items.size).toBe(0);
    expect(t.head).toBe(3);
  });

  it("never throws on hostile rows", () => {
    const hostile = [
      null,
      42,
      { seq: "5", at: 0, v: 1, body: ready },
      { seq: Number.NaN, at: 0, v: 1, body: ready },
      { seq: 1.5, at: 0, v: 1, body: ready },
      { seq: 6, at: "now", v: 1, body: { type: "item_open", itemId: "__proto__", kind: "text" } },
      {
        seq: 7,
        at: 0,
        v: 1,
        body: { type: "item_delta", itemId: "__proto__", channel: "text", text: "x" },
      },
      {
        seq: 8,
        at: 0,
        v: 1,
        body: {
          type: "item_enrich",
          itemId: "__proto__",
          data: JSON.parse('{"__proto__":{"polluted":1}}'),
        },
      },
    ];
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- hostile rows on purpose
    const t = applyEvents(emptyTranscript(), hostile as LogRow<unknown>[]);
    expect(t.head).toBe(8);
    expect(t.items.get("__proto__")?.text).toBe("x");
    expect(Object.getPrototypeOf(t.items.get("__proto__")?.enrich)).toBe(Object.prototype);
    expect(({} as Record<string, unknown>)["polluted"]).toBeUndefined();
  });

  it("extend-collapsed deltas fold to the same transcript as live deltas", () => {
    // Live: each extend arrives as a row carrying only the unseen text.
    const live = applyEvents(
      applyEvents(
        fold([ready, turn, textOpen, delta("Hel")]),
        rows([delta("lo, "), delta("world")], 5),
      ),
      [],
    );
    // After a reset: the collapsed entry arrives once, at its latest seq, with the whole text.
    const collapsed = applyEvents(emptyTranscript(), [
      ...rows([ready, turn, textOpen]),
      { seq: 6, at: 1006, v: 1, body: delta("Hello, world") },
    ]);
    expect(collapsed.items.get("x1")?.text).toBe("Hello, world");
    expect(collapsed.items).toEqual(live.items);
    expect(collapsed.order).toEqual(live.order);
    expect(collapsed.head).toBe(live.head);
  });

  it("an extend removed by its final leaves only the final", () => {
    const t = applyEvents(emptyTranscript(), [
      ...rows([ready, turn, textOpen]),
      { seq: 5, at: 0, v: 1, body: { type: "item_final", itemId: "x1", text: "Hello" } },
      { seq: 6, at: 0, v: 1, body: { type: "log.removed", key: "x1/text" } },
    ]);
    expect(t.items.get("x1")).toMatchObject({ text: "Hello", final: true });
    expect(t.head).toBe(6);
  });

  it("reads rows of an older registry version through its upgrade", () => {
    // Version 1 of this registry called the delta's item `id`; version 2 renamed it to `itemId`.
    const v2 = defineEventTypes({
      prefix: "",
      version: 2,
      types: AGENT_EVENT_SCHEMAS,
      upgrade: {
        1: (body: Json): Json => {
          if (typeof body !== "object" || body === null || Array.isArray(body)) return body;
          if (body["type"] !== "item_delta") return body;
          const { id, ...rest } = body;
          return id === undefined ? body : { ...rest, itemId: id };
        },
      },
    });
    const foldV2 = createFold(v2);
    const t = foldV2(emptyTranscript(), [
      { seq: 1, at: 0, v: 1, body: ready },
      { seq: 2, at: 0, v: 1, body: textOpen },
      {
        seq: 3,
        at: 0,
        v: 1,
        body: { type: "item_delta", id: "x1", channel: "text", text: "old " },
      },
      { seq: 4, at: 0, v: 2, body: delta("new") },
      { seq: 5, at: 0, v: 3, body: delta("future") },
    ]);
    expect(t.items.get("x1")?.text).toBe("old new");
    expect(t.head).toBe(5);
  });
});

const permissionAsk = (requestKey: string, by?: "policy"): AgentEventBody => ({
  type: "request_open",
  request: { requestKey, kind: "permission", itemId: "k1", offered: ["allow_once", "deny"] },
  ...(by ? { by } : {}),
});

describe("applyEvents state", () => {
  it("derives every phase the log can show", () => {
    const open: AgentEventBody = {
      type: "request_open",
      request: {
        requestKey: "r1",
        kind: "permission",
        itemId: "k1",
        offered: ["allow_once", "deny"],
      },
    };
    const closed: AgentEventBody = {
      type: "request_closed",
      requestKey: "r1",
      how: "answered",
      decision: { kind: "deny", message: "no" },
      by: "policy",
    };
    const steps: [AgentEventBody, string][] = [
      [ready, "idle"],
      [turn, "working"],
      [open, "needs_input"],
      [closed, "working"],
      [permissionAsk("r2", "policy"), "working"],
      [ended, "idle"],
      [{ type: "session_exited", reason: "idle", resumable: true }, "dormant"],
      [ready, "idle"],
      [{ type: "session_exited", reason: "auth_required", resumable: false }, "failed"],
    ];
    let t = emptyTranscript();
    expect(t.phase).toBe("dormant");
    steps.forEach(([body, phase], i) => {
      t = applyEvents(t, [{ seq: i + 1, at: 0, v: 1, body }]);
      expect(t.phase).toBe(phase);
    });
    expect(t.requests.get("r1")).toMatchObject({ state: "answered", by: "policy", turnId: "t1" });
    expect(t.requests.get("r2")).toMatchObject({ state: "expired", unasked: true });
    expect(t.exit).toEqual({ reason: "auth_required", resumable: false });
  });

  it("a request its turn left open expires with the turn; one between turns stays open", () => {
    const t = fold([
      ready,
      prompt,
      turn,
      toolOpen,
      permissionAsk("r1"),
      { type: "item_final", itemId: "k1", status: "cancelled" },
      { type: "turn_ended", turnId: "t1", outcome: "interrupted" },
    ]);
    expect(t.requests.get("r1")).toMatchObject({ state: "expired", turnId: "t1" });
    expect(t.phase).toBe("idle");
    const between = applyEvents(t, rows([permissionAsk("r2")], 8));
    expect(between.phase).toBe("needs_input");
    const next = applyEvents(
      between,
      rows(
        [
          { type: "turn_started", turnId: "t2", clientIds: [] },
          { ...ended, turnId: "t2" },
        ],
        9,
      ),
    );
    expect(next.requests.get("r2")?.state).toBe("open");
  });

  it("a subagent's request outlives its turn and ends with the session", () => {
    const ask: AgentEventBody = {
      type: "request_open",
      request: { requestKey: "r1", kind: "permission", offered: ["allow_once"], subagent: true },
    };
    const t = fold([ready, turn, ask, ended]);
    expect(t.requests.get("r1")).toMatchObject({ state: "open" });
    expect(t.phase).toBe("needs_input");
    const gone = applyEvents(
      t,
      rows([{ type: "session_exited", reason: "crashed", resumable: true }], 5),
    );
    expect(gone.requests.get("r1")?.state).toBe("expired");
  });

  it("the first request_closed wins, and a close of an unknown request is ignored", () => {
    const open: AgentEventBody = {
      type: "request_open",
      request: {
        requestKey: "r1",
        kind: "question",
        offered: ["cancel"],
        questions: [{ id: "0", prompt: "p", multiSelect: false, allowOther: true, options: [] }],
      },
    };
    const t = fold([
      ready,
      { type: "request_closed", requestKey: "r0", how: "expired" },
      open,
      open,
      { type: "request_closed", requestKey: "r1", how: "expired", by: "backend" },
      { type: "request_closed", requestKey: "r1", how: "answered", by: "person" },
    ]);
    expect([...t.requests.keys()]).toEqual(["r1"]);
    expect(t.requests.get("r1")).toMatchObject({ state: "expired", by: "backend" });
    expect(t.order).toEqual([{ type: "request", requestKey: "r1" }]);
  });

  it("settings, pending settings and offers follow the latest event", () => {
    const t = fold([
      { ...ready, offers: { models: ["m1", "m2"], modes: ["default"] } },
      { type: "settings", settings: { model: "m1" }, pending: { model: "m2" } },
    ]);
    expect(t.settings).toEqual({ model: "m1" });
    expect(t.pendingSettings).toEqual({ model: "m2" });
    expect(t.offers?.models).toEqual(["m1", "m2"]);
    const applied = applyEvents(t, rows([{ type: "settings", settings: { model: "m2" } }], 3));
    expect(applied.pendingSettings).toBeUndefined();
    expect(applied.handle).toBe("h-1");
  });

  it("deliveries: queued then started, withdrawn by a final, started when the turn came first", () => {
    const queued: AgentEventBody = { ...prompt, itemId: "p2", clientId: "c2", delivery: "queued" };
    const withdrawn: AgentEventBody = { type: "item_final", itemId: "p3", delivery: "withdrawn" };
    const t = fold([
      ready,
      queued,
      { ...prompt, itemId: "p3", clientId: "c3", delivery: "queued" },
      { type: "turn_started", turnId: "t2", clientIds: ["c2", "c4"] },
      withdrawn,
      { ...prompt, itemId: "p4", clientId: "c4" },
    ]);
    expect(t.items.get("p2")?.delivery).toBe("started");
    expect(t.items.get("p3")?.delivery).toBe("withdrawn");
    expect(t.items.get("p4")?.delivery).toBe("started");
    expect(t.items.get("p4")?.kind).toBe("prompt");
  });

  it("a prompt that waited belongs to the turn that read it", () => {
    const waiting: AgentEventBody = { ...prompt, itemId: "p2", clientId: "c2", delivery: "queued" };
    const read: AgentEventBody = { type: "item_final", itemId: "p2", delivery: "steered" };
    const t = fold([ready, prompt, turn, waiting]);
    expect(t.items.get("p2")?.turnId).toBeUndefined();
    const after = applyEvents(t, rows([read], 5));
    expect(after.items.get("p2")).toMatchObject({ delivery: "steered", turnId: "t1" });
  });

  const gone: AgentEventBody = { type: "session_exited", reason: "crashed", resumable: true };
  const failed: AgentEventBody = { type: "turn_ended", turnId: "t1", outcome: "failed" };
  it.each<[string, readonly AgentEventBody[], string | undefined]>([
    ["no answer yet", [ready], undefined],
    ["an open answer", [ready, turn], undefined],
    ["a completed answer", [ready, turn, ended], undefined],
    ["a completed answer before a crash", [ready, turn, ended, gone], undefined],
    ["a stop by a person", [ready, turn, { ...failed, outcome: "interrupted" }], "stopped"],
    ["a session stopped in the middle", [ready, turn, { ...gone, reason: "stopped" }], "stopped"],
    ["an engine that died in the middle", [ready, turn, gone], "interrupted"],
    ["a host that died without a word", [ready, turn, ready], "interrupted"],
    [
      "a crash whose turn was closed first, in an older log",
      [ready, turn, failed, gone, ready],
      "interrupted",
    ],
    [
      "a crash long after a failure",
      [ready, turn, { ...failed, error: "overloaded" }, gone],
      "failed",
    ],
    ["a crash that nothing can resume", [ready, turn, { ...gone, resumable: false }], "failed"],
    ["a limit", [ready, turn, { ...failed, reason: "limit", error: "no budget" }], "limit"],
    ["a limit before a crash", [ready, turn, { ...failed, reason: "limit" }, gone], "limit"],
    ["any other failure", [ready, turn, failed], "failed"],
    ["the next answer", [ready, turn, gone, ready, { ...turn, turnId: "t2" }], undefined],
  ])("endingOf: %s", (_, log, ending) => {
    expect(endingOf(fold(log))).toBe(ending);
  });

  it("turn usage and an ended turn without a start", () => {
    const t = fold([
      ready,
      {
        type: "turn_ended",
        turnId: "t9",
        outcome: "failed",
        error: "overloaded",
        usage: { inputTokens: 10, outputTokens: 5 },
        costUsd: 0.01,
      },
    ]);
    expect(t.turns.get("t9")).toMatchObject({
      outcome: "failed",
      error: "overloaded",
      costUsd: 0.01,
    });
    expect(t.lastTurn?.usage).toEqual({ inputTokens: 10, outputTokens: 5 });
  });

  it("tool channels stream separately from the text", () => {
    const t = fold([
      ready,
      turn,
      toolOpen,
      { type: "item_delta", itemId: "k1", channel: "tool_input", text: '{"command":' },
      { type: "item_delta", itemId: "k1", channel: "tool_input", text: '"ls"}' },
      { type: "item_delta", itemId: "k1", channel: "tool_output", text: "a\nb\n" },
    ]);
    expect(t.items.get("k1")).toMatchObject({
      toolInput: '{"command":"ls"}',
      toolOutput: "a\nb\n",
      text: "",
    });
  });

  describe("session_exited ends what the session left open", () => {
    const ask: AgentEventBody = {
      type: "request_open",
      request: {
        requestKey: "r1",
        kind: "permission",
        offered: ["allow_once", "deny"],
        itemId: "k1",
      },
    };
    const running = update("running", "so far");

    it("a stop expires the request, interrupts the turn and cancels the tool; a resume reads idle", () => {
      const t = fold([
        ready,
        prompt,
        turn,
        toolOpen,
        running,
        ask,
        { type: "session_exited", reason: "stopped", resumable: true },
        ready,
      ]);
      expect(t.phase).toBe("idle");
      expect(t.requests.get("r1")?.state).toBe("expired");
      expect(t.turns.get("t1")).toMatchObject({ outcome: "interrupted" });
      expect(t.turns.get("t1")?.error).toBeUndefined();
      expect(t.lastTurn?.outcome).toBe("interrupted");
      expect(t.openTurn).toBeUndefined();
      expect(t.items.get("k1")).toMatchObject({ status: "cancelled", output: "so far" });
      expect(t.order.at(-1)).toEqual({ type: "turn_ended", turnId: "t1" });
    });

    it("a call that ran is lost until its result is found, and one that never ran is not", () => {
      const crash: AgentEventBody = { type: "session_exited", reason: "crashed", resumable: true };
      const allowed: AgentEventBody = {
        type: "request_closed",
        requestKey: "r1",
        how: "answered",
        decision: { kind: "allow", scope: "once" },
      };
      const found: AgentEventBody = {
        type: "item_final",
        itemId: "k1",
        status: "completed",
        output: "saved",
        lost: true,
      };
      const waited = fold([ready, turn, toolOpen, ask, crash, ready, found]).items.get("k1");
      expect(waited).toMatchObject({ status: "cancelled" });
      expect(waited).not.toHaveProperty("lost");
      const cut = [ready, turn, toolOpen, ask, allowed, crash, ready];
      expect(fold(cut).items.get("k1")).toMatchObject({ status: "cancelled", lost: true });
      const known = fold([...cut, found, { ...found, status: "failed" }]).items.get("k1");
      expect(known).toMatchObject({ status: "completed", output: "saved" });
      expect(known).not.toHaveProperty("lost");
      expect(fold([ready, found]).items.size).toBe(0);
    });

    it("a crash fails the turn with the exit message", () => {
      const t = fold([
        ready,
        turn,
        toolOpen,
        ask,
        { type: "session_exited", reason: "crashed", resumable: true, message: "engine died" },
      ]);
      expect(t.phase).toBe("dormant");
      expect(t.turns.get("t1")).toMatchObject({ outcome: "failed", error: "engine died" });
      expect(t.requests.get("r1")?.state).toBe("expired");
      expect(t.items.get("k1")?.status).toBe("cancelled");
    });

    it("what the backend closed itself before exiting holds", () => {
      const t = fold([
        ready,
        turn,
        toolOpen,
        ask,
        { type: "request_closed", requestKey: "r1", how: "cancelled", by: "backend" },
        update("failed", "boom"),
        { type: "turn_ended", turnId: "t1", outcome: "interrupted" },
        {
          type: "item_open",
          itemId: "k2",
          kind: "tool",
          tool: { name: "x", family: "other", input: {} },
        },
        { type: "item_final", itemId: "k2" },
        { type: "session_exited", reason: "crashed", resumable: true },
      ]);
      expect(t.requests.get("r1")?.state).toBe("cancelled");
      expect(t.items.get("k1")).toMatchObject({ status: "failed", output: "boom" });
      expect(t.items.get("k2")?.status).toBeUndefined();
      expect(t.turns.get("t1")).toMatchObject({ outcome: "interrupted" });
      expect(t.order.filter((e) => e.type === "turn_ended")).toHaveLength(1);
    });
  });

  describe("a session_ready repeating the handle ends what the old session left open", () => {
    const ask: AgentEventBody = {
      type: "request_open",
      request: { requestKey: "r1", kind: "permission", offered: ["allow_once"], itemId: "k1" },
    };

    it("a restart without session_exited fails the turn, expires the request, cancels the tool", () => {
      const t = fold([ready, prompt, turn, toolOpen, ask, ready]);
      expect(t.phase).toBe("idle");
      expect(t.openTurn).toBeUndefined();
      expect(t.requests.get("r1")?.state).toBe("expired");
      expect(t.items.get("k1")?.status).toBe("cancelled");
      expect(t.turns.get("t1")).toMatchObject({ outcome: "failed" });
      expect(t.turns.get("t1")?.error).toBeUndefined();
      expect(t.order.at(-1)).toEqual({ type: "turn_ended", turnId: "t1" });
      const next = applyEvents(
        t,
        rows(
          [
            { ...prompt, itemId: "p2", clientId: "c2" },
            { type: "turn_started", turnId: "t2", clientIds: ["c2"] },
            { type: "turn_ended", turnId: "t2", outcome: "completed" },
          ],
          7,
        ),
      );
      expect(next.phase).toBe("idle");
      expect(next.requests.get("r1")?.state).toBe("expired");
    });

    it("a new handle keeps the session going: the turn and request stay open", () => {
      const t = fold([ready, turn, toolOpen, ask, { ...ready, handle: "h-2" }]);
      expect(t.handle).toBe("h-2");
      expect(t.phase).toBe("needs_input");
      expect(t.openTurn).toBe("t1");
      expect(t.requests.get("r1")?.state).toBe("open");
    });
  });

  it("a call with no row above head returns the same transcript", () => {
    const t = fold([ready, turn]);
    expect(applyEvents(t, [])).toBe(t);
    expect(applyEvents(t, rows([ended], 1))).toBe(t);
    expect(applyEvents(t, rows([ended], 3))).not.toBe(t);
  });

  it("never changes the transcript it is given", () => {
    const before = fold([ready, turn, textOpen, delta("a")]);
    const snapshot = structuredClone({
      items: [...before.items.entries()],
      order: before.order,
      head: before.head,
      phase: before.phase,
    });
    applyEvents(
      before,
      rows([delta("b"), ended, { type: "notice", notice: { kind: "other" } }], 5),
    );
    expect({
      items: [...before.items.entries()],
      order: before.order,
      head: before.head,
      phase: before.phase,
    }).toEqual(snapshot);
  });
});
