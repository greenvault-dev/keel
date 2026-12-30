// Every case of every contract fails for a deliberately wrong implementation, so a backend, client, factory
// or meter cannot pass a case by accident. Each mutant breaks one promise of a passing fake, and must fail
// with a contract failure (ConformanceError, or an assertion of ctx.equal), not by accident.
import type { Json } from "@keel-kit/base";
import type { Contract } from "@keel-kit/contract-kit";
import { unstorableTextAt } from "@keel-kit/event-log";
import { ok } from "@keel-kit/result";
import { describe, expect, it } from "vitest";
import type {
  AgentBackend,
  AgentSession,
  Capabilities,
  InprocTool,
  Outcome,
  StartSpec,
} from "../src/backend.ts";
import type { AgentEventBody } from "../src/events.ts";
import type { MessagesChunk, MessagesClient } from "../src/messages.ts";
import type { AgentRequest } from "../src/schemas.ts";
import {
  ROLE_SPECS,
  SCRIPTED_CAPABILITIES,
  scriptedBackendFactory,
} from "../src/testing/backend.ts";
import { fakeModelStepMeter } from "../src/testing/model-step-meter.ts";
import {
  type BackendFactory,
  backendContract,
  CONFORMANCE_ROLES,
  type McpClientFactorySubject,
  type MessagesClientFactory,
  type ModelStepMeterSubject,
  mcpClientFactoryContract,
  messagesClientContract,
  modelStepMeterContract,
} from "../src/testing.ts";
import { MINIMAL, mcpSubject, recordedFactory, STEER } from "./support.ts";

/** Fails unless `e` is a contract failure, whose message matches `kills` when given. */
function expectKilled(e: unknown, kills?: RegExp): void {
  expect(e).toBeInstanceOf(Error);
  const error = e instanceof Error ? e : new Error(String(e));
  expect(["ConformanceError", "AssertionError"]).toContain(error.name);
  if (kills !== undefined) expect(error.message).toMatch(kills);
}

/** Runs one case of a contract directly; returns what it threw, or undefined when it passed. */
async function runCase<S>(contract: Contract<S>, name: string, subject: S): Promise<unknown> {
  const c = contract.cases.find((x) => x.name === name);
  if (c === undefined) throw new Error(`no case ${name}`);
  const ac = new AbortController();
  const cleanups: (() => void | Promise<void>)[] = [];
  try {
    await c.run(subject, {
      signal: ac.signal,
      onCleanup: (fn) => {
        cleanups.push(fn);
      },
      equal: (a, b, label) => expect(a, label).toEqual(b),
    });
    return undefined;
  } catch (e) {
    return e ?? new Error("threw undefined");
  } finally {
    ac.abort();
    for (const fn of cleanups.toReversed()) await Promise.resolve(fn()).catch(() => {});
  }
}

// ---- backend ----

/** Dispatches any value, as a hostile caller would; the scripted session returns an Outcome for it. */
function dispatchAny(session: AgentSession, c: unknown): Outcome {
  const fn: unknown = Reflect.get(session, "dispatch");
  if (typeof fn !== "function") throw new TypeError("no dispatch");
  const out: unknown = Reflect.apply(fn, session, [c]);
  if (typeof out !== "object" || out === null || !("status" in out))
    throw new TypeError("no outcome");
  return out as Outcome; // oxlint-disable-line typescript/no-unsafe-type-assertion -- checked shape of a test double
}
const withField = (c: unknown, key: string, value: unknown): unknown => {
  const copy: Record<string, unknown> = typeof c === "object" && c !== null ? { ...c } : {};
  if (value === undefined) Reflect.deleteProperty(copy, key);
  else copy[key] = value;
  return copy;
};

/** The turn a mutant last saw start. */
let lastTurnId = "";

interface Mutation {
  /** What the backend announces (default SCRIPTED_CAPABILITIES); the honest backend passes under it too. */
  profile?: Capabilities;
  readsBetweenSteps?: boolean;
  /** The failure message the mutant must produce. */
  kills?: RegExp;
  emit?(b: AgentEventBody, out: (b: AgentEventBody) => void): void;
  dispatch?(c: unknown, inner: (c: unknown) => Outcome, seen: readonly AgentEventBody[]): Outcome;
  spec?(s: StartSpec): StartSpec;
  caps?(c: Capabilities): Capabilities;
  stop?(
    inner: () => Promise<void>,
    later: (fn: () => void) => void,
    seen: readonly AgentEventBody[],
  ): Promise<void>;
  backend?(b: AgentBackend): AgentBackend;
}

const honestFactory = (m: Mutation): BackendFactory =>
  scriptedBackendFactory({
    capabilities: m.profile ?? SCRIPTED_CAPABILITIES,
    readsBetweenSteps: m.readsBetweenSteps ?? false,
  });

function mutant(m: Mutation): BackendFactory {
  const good = honestFactory(m);
  return async (role) => {
    const s = await good(role);
    const inner = s.backend;
    const wrapped: AgentBackend = {
      id: inner.id,
      capabilities: () =>
        m.caps === undefined ? inner.capabilities() : m.caps(inner.capabilities()),
      start(spec, deps) {
        const seen: AgentEventBody[] = [];
        const session = inner.start(m.spec === undefined ? spec : m.spec(spec), {
          ...deps,
          emit: (b) => {
            seen.push(b);
            if (m.emit === undefined) deps.emit(b);
            else m.emit(b, (x) => deps.emit(x));
          },
        });
        const out: AgentSession = {
          dispatch: (c) =>
            m.dispatch === undefined
              ? session.dispatch(c)
              : m.dispatch(c, (x) => dispatchAny(session, x), seen),
          stop: (g) =>
            m.stop === undefined
              ? session.stop(g)
              : m.stop(
                  () => session.stop(g),
                  (fn) => deps.clock.setTimeout(fn, 10),
                  seen,
                ),
        };
        return out;
      },
      ...(inner.readHistory === undefined ? {} : { readHistory: inner.readHistory.bind(inner) }),
      ...(inner.listHistory === undefined ? {} : { listHistory: inner.listHistory.bind(inner) }),
    };
    return { ...s, backend: m.backend === undefined ? wrapped : m.backend(wrapped) };
  };
}

const field = (c: unknown, key: string): unknown =>
  typeof c === "object" && c !== null ? Reflect.get(c, key) : undefined;
const lastRequest = (seen: readonly AgentEventBody[]): AgentRequest | undefined =>
  seen.filter((b) => b.type === "request_open").at(-1)?.request;
const turnOpen = (seen: readonly AgentEventBody[]): boolean =>
  seen.filter((b) => b.type === "turn_started").length >
  seen.filter((b) => b.type === "turn_ended").length;

const dropField =
  (key: string) =>
  (s: StartSpec): StartSpec => {
    const copy = { ...s };
    Reflect.deleteProperty(copy, key);
    return copy;
  };
const turnWithout = (c: unknown, key: string): unknown => {
  const turn = field(c, "turn");
  return turn === undefined ? c : withField(c, "turn", withField(turn, key, undefined));
};

/** The spec with every in-process tool changed. */
const withTools =
  (change: (t: InprocTool) => InprocTool) =>
  (s: StartSpec): StartSpec => {
    if (s.mcp === "inherit") return s;
    const strict = Object.fromEntries(
      Object.entries(s.mcp.strict).map(([name, x]) => [
        name,
        x.transport === "inproc" ? { ...x, tools: x.tools.map(change) } : x,
      ]),
    );
    return { ...s, mcp: { strict } };
  };

const BACKEND_MUTANTS: Record<string, Mutation | readonly Mutation[]> = {
  plain_turn: {
    emit: (b, out) => out(b.type === "item_open" && b.kind === "prompt" ? { ...b, meta: {} } : b),
  },
  tool_auto: {
    emit: (b, out) =>
      out(b.type === "item_final" && b.status === "completed" ? { ...b, status: "failed" } : b),
  },
  permission_allow: [
    { dispatch: (c, inner) => (field(c, "op") === "respond" ? { status: "ok" } : inner(c)) },
    {
      // Skips checkDecision: takes any decision, as an allow once.
      dispatch: (c, inner) =>
        field(c, "op") === "respond"
          ? inner(withField(c, "decision", { kind: "allow", scope: "once" }))
          : inner(c),
      kills: /must be refused rejected/,
    },
  ],
  permission_interrupt: [
    {
      // Ends the interrupted turn without closing its permission request.
      emit: (b, out) =>
        b.type === "request_closed" && b.how === "cancelled" && b.by === "backend"
          ? undefined
          : out(b),
      kills: /still open/,
    },
    {
      // Runs the tool once the interrupt lands.
      emit: (b, out) =>
        out(
          b.type === "item_final" && b.status === "cancelled" ? { ...b, status: "completed" } : b,
        ),
      kills: /the tool ran/,
    },
  ],
  permission_deny: {
    emit: (b, out) =>
      out(b.type === "item_final" && b.status === "denied" ? { ...b, status: "completed" } : b),
  },
  question: {
    emit: (b, out) =>
      out(b.type === "request_open" ? { ...b, request: { ...b.request, questions: [] } } : b),
  },
  answer_validation: {
    // Accepts any answer by swapping in a valid one.
    dispatch: (c, inner, seen) => {
      const req = lastRequest(seen);
      const q = req?.questions?.[0];
      if (field(c, "op") !== "respond" || req === undefined || q === undefined) return inner(c);
      const label = q.options[0]?.label ?? "";
      return inner(
        withField(c, "decision", { kind: "answer", answers: { [q.id]: { selected: [label] } } }),
      );
    },
  },
  interrupt_mid_turn: [
    { dispatch: (c, inner) => (field(c, "op") === "interrupt" ? { status: "ok" } : inner(c)) },
    {
      // Reports a person's stop as a lost host.
      emit: (b, out) =>
        out(b.type === "turn_ended" && b.outcome === "interrupted" ? { ...b, reason: "lost" } : b),
      kills: /must read as stopped/,
    },
  ],
  send_mid_turn: [
    {
      dispatch: (c, inner, seen) =>
        field(c, "op") === "send" && turnOpen(seen)
          ? { status: "ok", delivery: "queued" }
          : inner(c),
    },
    {
      // Holds a steered message and never says that it was read.
      profile: STEER,
      readsBetweenSteps: true,
      emit: (b, out) => (b.type === "item_final" && b.delivery === "steered" ? undefined : out(b)),
      kills: /not steered/,
    },
  ],
  interrupt_waiting: {
    // Stops the answer and says nothing about the message that waited for it.
    emit: (b, out) => (b.type === "item_final" && b.delivery === "withdrawn" ? undefined : out(b)),
    kills: /left the waiting message/,
  },
  crash_mid_turn: [
    { emit: (b, out) => out(b.type === "session_exited" ? { ...b, reason: "stopped" } : b) },
    {
      // Ends the answer as an ordinary failure before it reports the crash.
      emit: (b, out) => {
        if (b.type === "session_exited")
          out({ type: "turn_ended", turnId: lastTurnId, outcome: "failed", error: "gone" });
        if (b.type === "turn_started") lastTurnId = b.turnId;
        out(b);
      },
      kills: /must read as interrupted/,
    },
  ],
  resume: {
    emit: (b, out) => out(b.type === "session_ready" ? { ...b, handle: "another-handle" } : b),
  },
  resume_after_idle_stop: {
    spec: (s) => {
      const { resume: _drop, ...rest } = s;
      return rest;
    },
  },
  mint_handle: {
    spec: (s) => {
      const { handle: _drop, ...rest } = s;
      return rest;
    },
  },
  fork: {
    spec: (s) => {
      const { fork: _drop, ...rest } = s;
      return rest;
    },
  },
  configure: [
    { emit: (b, out) => (b.type === "settings" ? undefined : out(b)) },
    {
      // An announced configure with nothing to choose from is not exercised: the role says so.
      emit: (b, out) => {
        if (b.type !== "session_ready") return out(b);
        const { offers: _drop, ...rest } = b;
        out(rest);
      },
      kills: /offers no value that differs/,
    },
  ],
  auth_required: {
    emit: (b, out) => out(b.type === "session_exited" ? { ...b, reason: "crashed" } : b),
  },
  isolation_rejected: [
    { spec: () => ROLE_SPECS.plain_turn },
    {
      // Enforces every unproven field but env.
      profile: STEER,
      spec: (s) => (s.env === "inherit" ? s : { ...s, env: "inherit" }),
      kills: /restrictive env/,
    },
  ],
  inproc_tool: [
    { spec: (s) => ({ ...s, mcp: "inherit" }) },
    {
      // Announces callIds and gives none.
      spec: withTools((t) => ({
        ...t,
        run: (input, { callId: _, ...ctx }) => t.run(input, ctx),
      })),
      kills: /the call has no callId/,
    },
  ],
  recover_call: [
    {
      // Never asks the tool.
      spec: withTools((t) => {
        const copy = { ...t };
        Reflect.deleteProperty(copy, "recover");
        return copy;
      }),
      kills: /never asked/,
    },
    {
      // Carries the lost call out again.
      spec: withTools((t) => ({
        ...t,
        recover: (ctx) => {
          void t.run({}, ctx);
          return t.recover?.(ctx) ?? Promise.resolve(undefined);
        },
      })),
      kills: /run again/,
    },
    {
      // Looks at the call again under another id.
      spec: withTools((t) => ({
        ...t,
        recover: async (ctx) => await t.recover?.({ ...ctx, callId: `${ctx.callId}-again` }),
      })),
      kills: /recover was asked about/,
    },
  ],
  per_turn_input: [
    {
      dispatch: (c, inner) => {
        return field(c, "op") === "send" ? inner(withField(c, "turn", undefined)) : inner(c);
      },
    },
    {
      // Announces tools per turn and ignores them.
      dispatch: (c, inner) =>
        field(c, "op") === "send" ? inner(turnWithout(c, "tools")) : inner(c),
      kills: /turn\.tools left the conformance server out/,
    },
  ],
  notice_after_turn_end: { emit: (b, out) => (b.type === "notice" ? undefined : out(b)) },
  history: {
    backend: (b) => ({
      id: b.id,
      capabilities: () => b.capabilities(),
      start: (spec, deps) => b.start(spec, deps),
      readHistory: () => Promise.resolve(ok([])),
      ...(b.listHistory === undefined ? {} : { listHistory: b.listHistory.bind(b) }),
    }),
  },
  "a spec checkSpec refuses exits spec_rejected": [
    { spec: () => ROLE_SPECS.plain_turn, kills: /a malformed spec/ },
    { spec: dropField("limits"), kills: /limits\.maxTurns/ },
    {
      spec: (s) => (s.fork === true && s.resume === undefined ? dropField("fork")(s) : s),
      kills: /fork without resume/,
    },
    {
      // Mints a handle although it announces it cannot.
      profile: STEER,
      spec: (s) => (s.resume === undefined ? dropField("handle")(s) : s),
      kills: /handle to mint without mintHandle/,
    },
    {
      // Serves a transport it does not announce.
      profile: MINIMAL,
      spec: (s) =>
        s.mcp !== "inherit" && Object.values(s.mcp.strict).some((x) => x.transport !== "inproc")
          ? { ...s, mcp: "inherit" }
          : s,
      kills: /strict server over stdio/,
    },
  ],
  "what is not announced is refused": [
    {
      // Accepts a per-turn field it does not announce.
      profile: MINIMAL,
      dispatch: (c, inner) =>
        field(c, "op") === "send"
          ? inner(turnWithout(turnWithout(c, "tools"), "systemPromptAppend"))
          : inner(c),
      kills: /must be refused unsupported/,
    },
    {
      // Steers a mid-turn send under midTurnSend none.
      profile: MINIMAL,
      dispatch: (c, inner, seen) =>
        field(c, "op") === "send" && turnOpen(seen)
          ? { status: "ok", delivery: "steered" }
          : inner(c),
      kills: /must be refused busy/,
    },
  ],
  "capabilities are announced and consistent": {
    backend: (b) => {
      const listHistory = b.listHistory?.bind(b);
      return {
        id: b.id,
        capabilities: () => b.capabilities(),
        start: (spec, deps) => b.start(spec, deps),
        ...(listHistory === undefined ? {} : { listHistory }),
      };
    },
  },
  "dispatch never throws on hostile commands": [
    {
      dispatch: (c, inner) => {
        if (c === null) throw new TypeError("cannot read op of null");
        return inner(c);
      },
    },
    {
      // Takes a send whose text the log cannot store.
      dispatch: (c, inner) =>
        field(c, "op") === "send" && unstorableTextAt(c) !== undefined
          ? { status: "ok", delivery: "started" }
          : inner(c),
      kills: /must be refused rejected or unsupported/,
    },
    {
      // Runs a repeated send again under a fresh clientId.
      dispatch: (c, inner, seen) =>
        field(c, "op") === "send" &&
        seen.some((b) => b.type === "item_open" && b.clientId === field(c, "clientId"))
          ? inner(withField(c, "clientId", `${String(field(c, "clientId"))}-again`))
          : inner(c),
      kills: /repeats a clientId/,
    },
  ],
  "undeclared commands are refused unsupported": {
    caps: (c) => ({ ...c, commands: c.commands.filter((op) => op !== "configure") }),
  },
  "stop resolves after session_exited": [
    {
      stop: (inner, later) => {
        later(() => void inner());
        return Promise.resolve();
      },
    },
    {
      // Stopped before session_ready, emits no session_exited and goes on to start.
      stop: (inner, _later, seen) =>
        seen.some((b) => b.type === "session_ready") ? inner() : Promise.resolve(),
      kills: /stop\(\) resolved before session_exited/,
    },
  ],
};

describe("every backendContract case fails for a wrong backend", () => {
  it("has a mutant for every case and every role", () => {
    expect(Object.keys(BACKEND_MUTANTS).toSorted()).toEqual(
      backendContract.cases.map((c) => c.name).toSorted(),
    );
    for (const role of CONFORMANCE_ROLES) expect(BACKEND_MUTANTS).toHaveProperty(role);
  });
  const variants = Object.entries(BACKEND_MUTANTS).flatMap(([name, m]) =>
    (Array.isArray(m) ? m : [m]).map((x, i): [string, number, Mutation] => [name, i, x]),
  );
  it.each(variants)("%s (%i)", async (name, _i, m) => {
    expect(await runCase(backendContract, name, honestFactory(m))).toBeUndefined();
    expectKilled(await runCase(backendContract, name, mutant(m)), m.kills);
  });
});

// ---- messages-client ----

function mapStream(
  f: MessagesClientFactory,
  map: (chunks: AsyncIterable<MessagesChunk>, signal: AbortSignal) => AsyncIterable<MessagesChunk>,
  signal?: (s: AbortSignal) => AbortSignal,
): MessagesClientFactory {
  return async (scenario) => {
    const s = await f(scenario);
    const client: MessagesClient = {
      stream: (req, sig) =>
        map(s.client.stream(req, signal === undefined ? sig : signal(sig)), sig),
    };
    return { ...s, client };
  };
}

const MESSAGES_MUTANTS: Record<string, MessagesClientFactory> = {
  "reply ends with one done carrying usage": mapStream(recordedFactory, async function* (chunks) {
    yield* chunks;
    yield { type: "text_delta", index: 0, text: "late" };
  }),
  "tool use": mapStream(recordedFactory, async function* (chunks) {
    for await (const c of chunks) if (c.type !== "tool_use") yield c;
  }),
  "a failure ends with one error chunk": mapStream(recordedFactory, async function* (chunks) {
    for await (const c of chunks) {
      if (c.type === "error") throw new Error(c.error.message);
      yield c;
    }
  }),
  // Reports an abort as a lost connection.
  "an abort mid stream ends it aborted": mapStream(recordedFactory, async function* (chunks) {
    for await (const c of chunks)
      yield c.type === "error" && c.error.kind === "aborted"
        ? { type: "error", error: { kind: "network", message: "connection closed" } }
        : c;
  }),
  "an aborted signal yields only aborted": mapStream(recordedFactory, async function* (chunks) {
    yield { type: "message_start", model: "conformance-model" };
    yield* chunks;
  }),
};

describe("every messagesClientContract case fails for a wrong client", () => {
  it("has a mutant for every case", () => {
    expect(Object.keys(MESSAGES_MUTANTS).toSorted()).toEqual(
      messagesClientContract.cases.map((c) => c.name).toSorted(),
    );
  });
  it.each(Object.entries(MESSAGES_MUTANTS))("%s", async (name, f) => {
    expect(await runCase(messagesClientContract, name, recordedFactory)).toBeUndefined();
    expectKilled(await runCase(messagesClientContract, name, f));
  });
});

// ---- mcp-client-factory ----

type Conn = Awaited<ReturnType<McpClientFactorySubject["factory"]["connect"]>>;
function mcpMutant(
  change: (
    c: Extract<Conn, { ok: true }>["value"],
  ) => Partial<Extract<Conn, { ok: true }>["value"]>,
  connect?: McpClientFactorySubject["factory"]["connect"],
): McpClientFactorySubject {
  const s = mcpSubject();
  return {
    ...s,
    factory: {
      connect:
        connect ??
        (async (name, spec, signal) => {
          const r = await s.factory.connect(name, spec, signal);
          return r.ok ? ok({ ...r.value, ...change(r.value) }) : r;
        }),
    },
  };
}
const text = (t: string): Json => [{ type: "text", text: t }];

const MCP_MUTANTS: Record<string, () => McpClientFactorySubject> = {
  "list round trip": () =>
    mcpMutant((c) => ({
      listTools: async (sig) => {
        const r = await c.listTools(sig);
        return r.ok ? ok(r.value.filter((t) => t.name !== "wait")) : r;
      },
    })),
  "call round trip": () =>
    mcpMutant(() => ({
      callTool: () => Promise.resolve(ok({ content: text("wrong"), isError: false })),
    })),
  "isError passes through": () =>
    mcpMutant((c) => ({
      callTool: async (n, i, sig) => {
        const r = await c.callTool(n, i, sig);
        return r.ok ? ok({ ...r.value, isError: false }) : r;
      },
    })),
  "unknown tool": () =>
    mcpMutant((c) => ({
      callTool: (n, i, sig) =>
        n === "echo" || n === "fail" || n === "wait"
          ? c.callTool(n, i, sig)
          : Promise.resolve(ok({ content: [], isError: false })),
    })),
  "abort on signal": () =>
    mcpMutant((c) => ({
      callTool: (n, i) => c.callTool(n === "wait" ? "echo" : n, i, new AbortController().signal),
    })),
  "close settles every call in flight": () => mcpMutant(() => ({ close: () => Promise.resolve() })),
  "close is idempotent": () =>
    mcpMutant((c) => {
      let closed = false;
      return {
        close: () => {
          if (closed) return Promise.reject(new Error("already closed"));
          closed = true;
          return c.close();
        },
      };
    }),
  "connect failure is a value": () => {
    const s = mcpSubject();
    return mcpMutant(
      () => ({}),
      (name, spec, signal) =>
        name === s.unreachable.name
          ? Promise.reject(new Error("refused"))
          : s.factory.connect(name, spec, signal),
    );
  },
};

describe("every mcpClientFactoryContract case fails for a wrong factory", () => {
  it("has a mutant for every case", () => {
    expect(Object.keys(MCP_MUTANTS).toSorted()).toEqual(
      mcpClientFactoryContract.cases.map((c) => c.name).toSorted(),
    );
  });
  it.each(Object.entries(MCP_MUTANTS))("%s", async (name, make) => {
    expect(await runCase(mcpClientFactoryContract, name, mcpSubject())).toBeUndefined();
    expectKilled(await runCase(mcpClientFactoryContract, name, make()));
  });
});

// ---- model-step-meter ----

function meterSubject(
  change?: (m: ReturnType<typeof fakeModelStepMeter>) => Partial<ModelStepMeterSubject["meter"]>,
  exhaust?: boolean,
): ModelStepMeterSubject {
  const m = fakeModelStepMeter();
  const spent = (): number =>
    m.steps.reduce((n, x) => n + (x.usage?.inputTokens ?? 0) + (x.usage?.outputTokens ?? 0), 0);
  return {
    meter: { ...m, ...change?.(m) },
    exhaust: () => (exhaust === false ? undefined : m.refuse()),
    spent,
  };
}

const METER_MUTANTS: Record<string, () => ModelStepMeterSubject> = {
  "tickets are distinct per step": () =>
    meterSubject((m) => ({
      beforeRequest: async (s) => {
        const r = await m.beforeRequest(s);
        return r.ok ? ok({ ticket: "same" }) : r;
      },
    })),
  "a charge with or without usage resolves": () =>
    meterSubject((m) => ({
      afterResponse: (t, u) =>
        u === undefined ? Promise.reject(new Error("no usage")) : m.afterResponse(t, u),
    })),
  "a repeated or unknown charge is harmless": () => {
    // Books every charge, repeated or not.
    let booked = 0;
    const s = meterSubject((m) => ({
      afterResponse: async (t, u) => {
        booked += (u?.inputTokens ?? 0) + (u?.outputTokens ?? 0);
        await m.afterResponse(t, u);
      },
    }));
    return { ...s, spent: () => booked };
  },
  "an exhausted budget refuses the next step": () => meterSubject(undefined, false),
};

describe("every modelStepMeterContract case fails for a wrong meter", () => {
  it("has a mutant for every case", () => {
    expect(Object.keys(METER_MUTANTS).toSorted()).toEqual(
      modelStepMeterContract.cases.map((c) => c.name).toSorted(),
    );
  });
  it.each(Object.entries(METER_MUTANTS))("%s", async (name, make) => {
    expect(await runCase(modelStepMeterContract, name, meterSubject())).toBeUndefined();
    expectKilled(await runCase(modelStepMeterContract, name, make()));
  });
});
