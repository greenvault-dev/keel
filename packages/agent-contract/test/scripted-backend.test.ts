// What the scripted backend does beyond the roles: withdraw, forms, failed turns, tool choices.
import { fakeClock } from "@keel-kit/base/testing/clock";
import { sequentialIds } from "@keel-kit/base/testing/ids";
import { describe, expect, it } from "vitest";
import type { InprocTool, Outcome, Settled, StartSpec } from "../src/backend.ts";
import type { AgentEventBody } from "../src/events.ts";
import {
  type BackendScript,
  createScriptedBackend,
  ROLE_SPECS,
  SCRIPTED_CAPABILITIES,
  type ScriptedBackendOptions,
} from "../src/testing/backend.ts";
import { checkEventInvariants } from "../src/testing.ts";
import { applyEvents, emptyTranscript } from "../src/transcript.ts";

function run(
  script: BackendScript,
  spec: StartSpec = ROLE_SPECS.plain_turn,
  onEmit: (b: AgentEventBody) => void = () => {},
  options: Partial<ScriptedBackendOptions> = {},
) {
  const clock = fakeClock();
  const events: AgentEventBody[] = [];
  const backend = createScriptedBackend({
    capabilities: SCRIPTED_CAPABILITIES,
    scripts: [script],
    ...options,
  });
  const session = backend.start(spec, {
    emit: (b) => {
      events.push(b);
      onEmit(b);
    },
    clock,
    ids: sequentialIds(),
  });
  const settle = async (o: Outcome): Promise<Settled> => {
    if (o.status !== "pending") return o;
    let out: Settled | undefined;
    void o.settled.then((s) => {
      out = s;
    });
    await clock.advance(10);
    return out ?? { status: "error", message: "unsettled" };
  };
  return { clock, events, session, settle };
}
const reply = (text: string) => ({ steps: [{ text }] });
const send = (clientId: string) =>
  ({ op: "send", clientId, content: [{ type: "text", text: "go" }] }) as const;

/** The end of every item and turn, in order. */
const story = (events: readonly AgentEventBody[]) =>
  events.flatMap((b) =>
    b.type === "item_final" ? [b.text ?? b.delivery] : b.type === "turn_ended" ? [b.outcome] : [],
  );

describe("createScriptedBackend", () => {
  it("cuts text deltas between graphemes, so every delta can be stored", async () => {
    const text = "Fair winds \u26f5 and \ud83c\udf0a\ud83c\udf0a waves";
    const { clock, events, session } = run({ turns: [{ steps: [{ text, deltas: 3 }] }] });
    await clock.advance(1);
    session.dispatch(send("c1"));
    await clock.advance(1000);
    const deltas = events.flatMap((b) => (b.type === "item_delta" ? [b.text] : []));
    expect(deltas.length).toBeGreaterThan(1);
    expect(deltas.join("")).toBe(text);
    for (const d of deltas) expect(d.isWellFormed()).toBe(true);
    expect(checkEventInvariants(events)).toEqual([]);
  });

  it("refuses a send that repeats a clientId, also after a resume", async () => {
    const { clock, events, session, settle } = run({ turns: [reply("one"), reply("two")] });
    await clock.advance(1);
    expect(await settle(session.dispatch(send("c1")))).toEqual({
      status: "ok",
      delivery: "started",
    });
    await clock.advance(1000);
    const again = await settle(session.dispatch(send("c1")));
    expect(again).toMatchObject({ status: "refused", reason: "rejected" });
    expect(events.filter((b) => b.type === "turn_started")).toHaveLength(1);
    expect(checkEventInvariants(events)).toEqual([]);

    // A resumed session of the same handle refuses it too.
    const backend = createScriptedBackend({
      capabilities: SCRIPTED_CAPABILITIES,
      scripts: [{ turns: [reply("one")] }, { turns: [reply("two")] }],
    });
    const c2 = fakeClock();
    const first: AgentEventBody[] = [];
    const one = backend.start(ROLE_SPECS.plain_turn, {
      emit: (b) => first.push(b),
      clock: c2,
      ids: sequentialIds("a"),
    });
    await c2.advance(1);
    one.dispatch(send("c1"));
    await c2.advance(1000);
    void one.stop();
    await c2.advance(10);
    const handle = first.find((b) => b.type === "session_ready")?.handle;
    expect(handle).toBeDefined();
    const second: AgentEventBody[] = [];
    const two = backend.start(
      { ...ROLE_SPECS.plain_turn, ...(handle === undefined ? {} : { resume: handle }) },
      { emit: (b) => second.push(b), clock: c2, ids: sequentialIds("b") },
    );
    await c2.advance(1);
    expect(second.map((b) => b.type)).toEqual(["session_ready"]);
    expect(two.dispatch(send("c1"))).toMatchObject({ status: "refused", reason: "rejected" });
    expect(two.dispatch(send("c2")).status).not.toBe("refused");
  });

  it("reads an optional field set to undefined as absent", async () => {
    const spec: StartSpec = { ...ROLE_SPECS.plain_turn };
    Reflect.set(spec, "resume", undefined);
    Reflect.set(spec, "systemPromptAppend", undefined);
    const { clock, events, session, settle } = run({ turns: [reply("hi")] }, spec);
    await clock.advance(1);
    expect(events.map((b) => b.type)).toEqual(["session_ready"]);
    const command = { ...send("c1") };
    Reflect.set(command, "meta", undefined);
    Reflect.set(command, "turn", { systemPromptAppend: undefined });
    expect(await settle(session.dispatch(command))).toEqual({ status: "ok", delivery: "started" });
    expect(events.find((b) => b.type === "item_open")).not.toHaveProperty("meta");
  });

  it("a request left open by a stop is gone from the transcript after a resume", async () => {
    const clock = fakeClock();
    const ids = sequentialIds();
    const bodies: AgentEventBody[] = [];
    const emit = (b: AgentEventBody): void => {
      bodies.push(b);
    };
    const backend = createScriptedBackend({
      capabilities: SCRIPTED_CAPABILITIES,
      scripts: [
        { turns: [{ steps: [{ tool: { name: "bash", family: "shell", input: {} }, ask: true }] }] },
      ],
    });
    const one = backend.start(ROLE_SPECS.plain_turn, { clock, ids, emit });
    await clock.advance(10);
    one.dispatch(send("c1"));
    await clock.advance(100);
    expect(bodies.some((b) => b.type === "request_open")).toBe(true);
    await one.stop();
    const ready = bodies.find((b) => b.type === "session_ready");
    if (ready?.type !== "session_ready") throw new Error("no session_ready");
    const two = backend.start(
      { ...ROLE_SPECS.plain_turn, resume: ready.handle },
      { clock, ids, emit },
    );
    await clock.advance(10);
    const t = applyEvents(
      emptyTranscript(),
      bodies.map((body, i) => ({ seq: i + 1, at: 0, v: 1, body })),
    );
    expect(t.phase).toBe("idle");
    expect([...t.requests.values()].map((r) => r.state)).toEqual(["expired"]);
    expect([...t.turns.values()].map((x) => x.outcome)).toEqual(["interrupted"]);
    await two.stop();
  });

  it("withdraws a queued send and runs the rest", async () => {
    const r = run({ turns: [{ steps: [{ wait: 100 }] }] });
    await r.clock.advance(1);
    await r.settle(r.session.dispatch(send("c1")));
    expect(r.session.dispatch(send("c2"))).toEqual({ status: "ok", delivery: "queued" });
    expect(r.session.dispatch({ op: "withdraw", clientId: "c2" })).toEqual({
      status: "ok",
      delivery: "withdrawn",
    });
    expect(r.session.dispatch({ op: "withdraw", clientId: "c2" })).toMatchObject({
      status: "refused",
      reason: "rejected",
    });
    await r.clock.advance(200);
    expect(r.events.filter((b) => b.type === "turn_started")).toHaveLength(1);
    expect(r.events).toContainEqual(
      expect.objectContaining({ type: "item_final", delivery: "withdrawn" }),
    );
    expect(checkEventInvariants(r.events)).toEqual([]);
  });

  it("asks a form and echoes the submitted content", async () => {
    const r = run({
      turns: [{ steps: [{ form: { schema: { type: "object" }, title: "Details" } }] }],
    });
    await r.clock.advance(1);
    await r.settle(r.session.dispatch(send("c1")));
    await r.clock.advance(5);
    const open = r.events.find((b) => b.type === "request_open");
    if (open?.type !== "request_open") throw new Error("no form");
    expect(open.request).toMatchObject({ kind: "form", title: "Details" });
    expect(
      r.session.dispatch({
        op: "respond",
        requestKey: open.request.requestKey,
        decision: { kind: "submit", content: { a: 1 } },
      }),
    ).toEqual({ status: "ok" });
    await r.clock.advance(20);
    expect(r.events).toContainEqual(
      expect.objectContaining({ type: "item_final", text: '{"a":1}' }),
    );
    expect(r.events.at(-1)).toMatchObject({ type: "turn_ended", outcome: "completed" });
  });

  it("ends a failed turn with its error and denies a tool the start spec leaves out", async () => {
    const spec: StartSpec = {
      ...ROLE_SPECS.plain_turn,
      tools: { only: { allow: [{ family: "read" }] } },
    };
    const r = run(
      {
        turns: [
          {
            steps: [
              { tool: { name: "rm", family: "shell", input: {} } },
              { fail: "out of credit" },
              { text: "unreached" },
            ],
          },
        ],
      },
      spec,
    );
    await r.clock.advance(1);
    await r.settle(r.session.dispatch(send("c1")));
    await r.clock.advance(20);
    expect(r.events).toContainEqual(
      expect.objectContaining({ type: "item_final", status: "denied" }),
    );
    expect(r.events.at(-1)).toMatchObject({
      type: "turn_ended",
      outcome: "failed",
      error: "out of credit",
    });
    expect(checkEventInvariants(r.events)).toEqual([]);
  });

  it("a send made as a turn ends queues behind the sends already queued", async () => {
    let session: { dispatch: (c: ReturnType<typeof send>) => Outcome } | undefined;
    let sent = false;
    const r = run(
      {
        turns: [
          { steps: [{ wait: 100 }], after: [{ kind: "storage_loss", message: "lost" }] },
          { steps: [{ text: "two" }] },
          { steps: [{ text: "three" }] },
        ],
      },
      ROLE_SPECS.plain_turn,
      (b) => {
        if (b.type !== "turn_ended" || sent) return;
        sent = true;
        // A manager reacting to the event, synchronously and from a microtask.
        expect(session?.dispatch(send("c3"))).toEqual({ status: "ok", delivery: "queued" });
        queueMicrotask(() => void session?.dispatch(send("c4")));
      },
    );
    session = r.session;
    await r.clock.advance(1);
    await r.settle(r.session.dispatch(send("c1")));
    expect(r.session.dispatch(send("c2"))).toEqual({ status: "ok", delivery: "queued" });
    await r.clock.advance(500);
    const started = r.events.flatMap((b) => (b.type === "turn_started" ? [b.clientIds] : []));
    expect(started).toEqual([["c1"], ["c2"], ["c3"], ["c4"]]);
    expect(checkEventInvariants(r.events)).toEqual([]);
  });

  it("applies each queued send's own TurnInput in its own turn", async () => {
    const seen: unknown[] = [];
    const tool: InprocTool = {
      name: "echo",
      description: "Records the context.",
      inputSchema: { type: "object" },
      run: (_input, ctx) => {
        seen.push(ctx.context);
        return Promise.resolve({ content: "ok" });
      },
    };
    const step = { inproc: { server: "s", tool: "echo", input: {} } };
    const r = run(
      { turns: [{ steps: [{ wait: 100 }] }, { steps: [step] }, { steps: [step] }] },
      { ...ROLE_SPECS.plain_turn, mcp: { strict: { s: { transport: "inproc", tools: [tool] } } } },
    );
    await r.clock.advance(1);
    await r.settle(r.session.dispatch(send("c1")));
    for (const [clientId, n] of [
      ["c2", 2],
      ["c3", 3],
    ] as const)
      expect(r.session.dispatch({ ...send(clientId), turn: { context: { n } } })).toMatchObject({
        status: "ok",
        delivery: "queued",
      });
    await r.clock.advance(500);
    expect(seen).toEqual([{ n: 2 }, { n: 3 }]);
    expect(checkEventInvariants(r.events)).toEqual([]);
  });

  describe("a steered message that waits for the running step", () => {
    const steering = {
      capabilities: { ...SCRIPTED_CAPABILITIES, midTurnSend: "steer" },
      readsBetweenSteps: true,
    } as const;
    const second = async (script: BackendScript) => {
      const r = run(script, undefined, undefined, steering);
      await r.clock.advance(1);
      await r.settle(r.session.dispatch(send("c1")));
      expect(r.session.dispatch(send("c2"))).toEqual({ status: "ok", delivery: "queued" });
      return r;
    };

    it("is read before the next step, or answered in the same turn after the last one", async () => {
      const between = await second({ turns: [{ steps: [{ wait: 100 }, { text: "Next." }] }] });
      await between.clock.advance(500);
      expect(story(between.events)).toEqual(["steered", "Next.", "completed"]);
      const last = await second({ turns: [{ steps: [{ wait: 100 }] }] });
      await last.clock.advance(500);
      expect(story(last.events)).toEqual(["steered", "Scripted reply.", "completed"]);
      expect(last.events.filter((b) => b.type === "turn_started")).toHaveLength(1);
      expect(checkEventInvariants(last.events)).toEqual([]);
    });

    it("can be withdrawn, and goes back when a limit ends the turn", async () => {
      const taken = await second({ turns: [{ steps: [{ wait: 100 }, { text: "Next." }] }] });
      expect(taken.session.dispatch({ op: "withdraw", clientId: "c2" })).toEqual({
        status: "ok",
        delivery: "withdrawn",
      });
      await taken.clock.advance(500);
      expect(story(taken.events)).toEqual(["withdrawn", "Next.", "completed"]);
      const limit = await second({
        turns: [{ steps: [{ wait: 100 }, { fail: "no budget", reason: "limit" }] }],
      });
      await limit.clock.advance(500);
      expect(story(limit.events)).toEqual(["withdrawn", "failed"]);
      expect(limit.events.at(-1)).toMatchObject({ outcome: "failed", reason: "limit" });
      expect(checkEventInvariants(limit.events)).toEqual([]);
    });
  });

  it("an interrupt settles while an in-process tool ignores its signal", async () => {
    const tool: InprocTool = {
      name: "hang",
      description: "Never answers.",
      inputSchema: { type: "object" },
      run: () => new Promise(() => {}),
    };
    const r = run(
      { turns: [{ steps: [{ inproc: { server: "s", tool: "hang", input: {} } }] }] },
      { ...ROLE_SPECS.plain_turn, mcp: { strict: { s: { transport: "inproc", tools: [tool] } } } },
    );
    await r.clock.advance(1);
    await r.settle(r.session.dispatch(send("c1")));
    await r.clock.advance(5);
    expect(await r.settle(r.session.dispatch({ op: "interrupt" }))).toEqual({ status: "ok" });
    expect(r.events).toContainEqual(
      expect.objectContaining({ type: "item_final", status: "cancelled" }),
    );
    expect(r.events.at(-1)).toMatchObject({ type: "turn_ended", outcome: "interrupted" });
    expect(checkEventInvariants(r.events)).toEqual([]);
  });
});
