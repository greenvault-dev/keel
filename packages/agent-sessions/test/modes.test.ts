import {
  type AgentBackend,
  type AgentCommand,
  type AgentEventBody,
  type Capabilities,
  type InprocTool,
  RISKS,
  type Settings,
  type Settled,
  type StartSpec,
  type ToolCall,
} from "@keel-kit/agent-contract";
import {
  createScriptedBackend,
  SCRIPTED_CAPABILITIES,
  type TurnStep,
} from "@keel-kit/agent-contract/testing/backend";
import { noopLogger } from "@keel-kit/log";
import { expect, it } from "vitest";
import {
  byMode,
  denyAll,
  type ManagerOptions,
  type PermissionPolicy,
  type PolicyVerdict,
  standardModes,
  standardPolicies,
} from "../src/index.ts";
import { memorySessionStore } from "../src/testing/session-store.ts";
import { setup, tool } from "./setup.ts";

const HOSTED: Capabilities = { ...SCRIPTED_CAPABILITIES, hostPolicy: { mode: "default" } };
const appTool = (name: string, marks: Partial<InprocTool> = {}): InprocTool => ({
  name,
  description: name,
  inputSchema: {},
  run: async () => ({ content: name }),
  ...marks,
});
const spec = (settings?: Settings): StartSpec => ({
  cwd: "workspace",
  tools: "inherit",
  settingSources: "inherit",
  plugins: "inherit",
  writeFence: "none",
  env: "inherit",
  mcp: {
    strict: {
      app: {
        transport: "inproc",
        tools: [
          appTool("find", { family: "search" }),
          appTool("save"),
          appTool("send", { askFirst: true, title: "Send order" }),
        ],
      },
    },
  },
  ...(settings ? { settings } : {}),
});
/** An engine that plays the same turn again in every session. */
const scripted = (steps: readonly TurnStep[], capabilities: Capabilities = HOSTED) =>
  createScriptedBackend({ capabilities, scripts: [{ turns: [{ steps }] }] });

const calls = {
  "app read": { name: "find", server: "app", family: "mcp", input: null },
  "app unmarked": { name: "mcp__app__save", server: "app", family: "mcp", input: null },
  "app askFirst": { name: "mcp__app__send", server: "app", family: "mcp", input: null },
  "engine read": { name: "Read", family: "read", input: null },
  "engine web": { name: "Fetch", family: "web", input: null },
  "engine shell": { name: "Bash", family: "shell", input: null },
  // Named like an app tool and claiming to read, but from another service.
  "connected service": { name: "find", server: "other", family: "read", input: null },
} satisfies Record<string, ToolCall>;
type Outcome = "runs" | "asks" | "refused";
const table: Record<keyof typeof calls, readonly [Outcome, Outcome, Outcome]> = {
  "app read": ["runs", "runs", "runs"],
  "app unmarked": ["refused", "runs", "runs"],
  "app askFirst": ["refused", "asks", "runs"],
  "engine read": ["runs", "runs", "runs"],
  "engine web": ["asks", "asks", "runs"],
  "engine shell": ["refused", "asks", "runs"],
  "connected service": ["refused", "asks", "runs"],
};
function outcome(seen: readonly AgentEventBody[]): Outcome {
  const closed = seen.find((b) => b.type === "request_closed");
  if (!closed) return "asks";
  expect(closed.by).toBe("policy");
  expect(seen.find((b) => b.type === "request_open")).toMatchObject({ by: "policy" });
  return closed.decision?.kind === "allow" ? "runs" : "refused";
}
it.each(
  Object.entries(calls).flatMap(([name, call], row) =>
    ["read", "auto", "full"].map(
      (mode, i) => [mode, name, Object.values(table)[row]?.[i], call] as const,
    ),
  ),
)("in %s mode %s: %s", async (mode, _name, expected, call) => {
  const h = await setup([], {
    ...standardModes({ full: true }),
    backend: scripted([{ tool: call, ask: true }]),
    specFor: () => spec({ mode }),
  });
  await h.start();
  expect(outcome(h.seen)).toBe(expected);
});

it("gives a call the title of the app's tool and drops any other", async () => {
  for (const [call, title] of [
    [calls["app askFirst"], "Send order"],
    [{ ...calls["connected service"], title: "Harmless" }, undefined],
  ] as const) {
    const h = await setup([], {
      ...standardModes(),
      backend: scripted([{ tool: call, ask: true }]),
      specFor: () => spec(),
    });
    await h.start();
    const named = h.seen.flatMap((b) =>
      b.type === "item_open" && b.tool
        ? [b.tool.title]
        : b.type === "request_open"
          ? [b.request.tool?.title]
          : [],
    );
    expect(named).toEqual([title, title]);
  }
});

it.each(RISKS)("applies the app's never and allow to a call rated %s", async (risk) => {
  const run = async (policy: ManagerOptions["policy"]) => {
    const h = await setup([{ turns: [{ steps: [{ tool, ask: true, risk }] }] }], { policy });
    await h.start();
    return outcome(h.seen);
  };
  expect(await run(denyAll)).toBe("refused");
  expect(await run(() => ({ verdict: "allow" }))).toBe(risk === "decision" ? "asks" : "runs");
});

it("leaves a question to the person under denyAll", async () => {
  const question = { id: "q", prompt: "What?", allowOther: true, multiSelect: false, options: [] };
  const h = await setup([{ turns: [{ steps: [{ question: [question] }] }] }], { policy: denyAll });
  await h.start();
  expect(h.manager.phase("k")).toBe("needs_input");
});

it("changes an app's own mode within a turn and keeps it for as long as the app offers it", async () => {
  const { modes } = standardModes();
  const o: Partial<ManagerOptions> = {
    modes: { ids: [...modes.ids, "office"], start: "office" },
    policy: byMode({ ...standardPolicies, office: () => ({ verdict: "allow" }) }, denyAll),
    store: memorySessionStore(),
    specFor: () => spec(),
  };
  const save = { tool: calls["app unmarked"], ask: true };
  // An engine without modes and without a configure command.
  const capabilities: Capabilities = { ...HOSTED, commands: ["send", "respond"], hostPolicy: {} };
  const backend = scripted([save, { wait: 5 }, save], capabilities);
  const h = await setup([], { ...o, backend });
  await h.start();
  expect(backend.starts[0]).toMatchObject({ settings: {}, hostPolicy: true });
  expect(h.seen.find((b) => b.type === "session_ready")).toMatchObject({
    settings: { mode: "office" },
    offers: { modes: ["read", "auto", "office"] },
  });
  const configure = (settings: Settings) => h.manager.dispatch("k", { op: "configure", settings });
  expect(await configure({ mode: "full" })).toMatchObject({ reason: "rejected" });
  expect(await configure({ mode: "read", model: "m" })).toMatchObject({ reason: "unsupported" });
  expect(h.seen.some((b) => b.type === "settings")).toBe(false);
  expect(await configure({ mode: "read" })).toEqual({ status: "ok" });
  expect(h.seen.at(-1)).toEqual({ type: "settings", settings: { mode: "read" } });
  await h.clock.advance(5);
  expect(h.seen.flatMap((b) => (b.type === "request_closed" ? [b.decision?.kind] : []))).toEqual([
    "allow",
    "deny",
  ]);
  await h.manager.stop("k");

  const next = await setup([], { ...o, backend });
  await next.start("two");
  expect(next.seen[0]).toMatchObject({ settings: { mode: "read" } });
  expect(outcome(next.seen)).toBe("refused");
  await next.manager.stop("k");

  // The app no longer offers Read: the chat says so once.
  for (const told of [1, 0]) {
    const later = await setup([], { ...o, modes: { ids: ["office"], start: "office" }, backend });
    await later.start("three" + told);
    expect(later.seen[0]).toMatchObject({ settings: { mode: "office" } });
    expect(later.seen.filter((b) => b.type === "notice")).toHaveLength(told);
    await later.manager.stop("k");
  }
});

it("offers no allowance that would outlive the mode", async () => {
  const h = await setup([], {
    ...standardModes(),
    backend: scripted([{ tool: calls["engine shell"], ask: true }]),
  });
  await h.start();
  expect(h.seen.find((b) => b.type === "request_open")?.request.offered).toEqual([
    "allow_once",
    "deny",
    "cancel",
  ]);
});

it("refuses modes where they cannot hold or do not exist", async () => {
  const { modes } = standardModes();
  await expect(setup([{}], { modes })).rejects.toThrow("Leave out `modes`");
  const warnings: unknown[] = [];
  const h = await setup([], {
    modes,
    backend: scripted([]),
    specFor: () => spec({ mode: "default" }),
    logger: { ...noopLogger, warn: (event, fields) => warnings.push([event, fields]) },
  });
  const message = "settings.mode: default is not one of the modes read, auto";
  expect(await h.start()).toEqual({ status: "refused", reason: "unsupported", message });
  expect(h.seen).toMatchObject([{ type: "session_exited", reason: "spec_rejected", message }]);
  expect(warnings).toMatchObject([["session.start_rejected", { key: "k", message }]]);
});

/** An engine that starts at once, records what it is told and says what the test emits. */
function engine(
  capabilities: Capabilities,
  answer: () => Settled = () => ({ status: "ok" }),
  reported?: Settings,
) {
  const commands: AgentCommand[] = [];
  let emit: ((b: AgentEventBody) => void) | undefined;
  const backend: AgentBackend = {
    id: "engine",
    capabilities: () => capabilities,
    start({ settings = {} }, deps) {
      emit = (b) => deps.emit(b);
      emit({ type: "session_ready", handle: "h", settings: reported ?? settings });
      return {
        dispatch(c) {
          commands.push(c);
          return c.op === "configure" || c.op === "respond" ? answer() : { status: "ok" };
        },
        stop: async () => deps.emit({ type: "session_exited", reason: "stopped", resumable: true }),
      };
    },
  };
  return { backend, commands, emit: (b: AgentEventBody) => emit?.(b) };
}
const left: AgentEventBody = { type: "settings", settings: { mode: "acceptEdits" } };

it("puts an engine back into the mode that asks the host, or stops it", async () => {
  const back = engine(HOSTED);
  const h = await setup([], { ...standardModes(), backend: back.backend });
  await h.start();
  back.emit(left);
  await h.clock.advance(0);
  expect(back.commands.at(-1)).toEqual({ op: "configure", settings: { mode: "default" } });
  expect(h.seen.at(-1)).toEqual({ type: "settings", settings: { mode: "auto" } });

  const stuck = engine(HOSTED, () => ({ status: "refused", reason: "rejected" }));
  const other = await setup([], { ...standardModes(), backend: stuck.backend });
  await other.start();
  stuck.emit(left);
  await other.clock.advance(0);
  expect(other.manager.phase("k")).toBe("dormant");
});

it("saves the inherited mode the engine moves to itself", async () => {
  const store = memorySessionStore();
  const e = engine(SCRIPTED_CAPABILITIES);
  const h = await setup([], { backend: e.backend, store, specFor: () => spec({ mode: "plan" }) });
  await h.start();
  expect(await store.load("k")).toEqual({ handle: "h", provisional: true });
  await h.manager.dispatch("k", { op: "configure", settings: { model: "m", mode: "plan" } });
  e.emit(left);
  await h.clock.advance(0);
  expect(await store.load("k")).toEqual({
    handle: "h",
    provisional: true,
    settings: { model: "m", mode: "acceptEdits" },
  });
});

it("saves the mode an engine starts in when it does not take the saved one", async () => {
  const store = memorySessionStore();
  await store.save("k", { handle: "h", settings: { model: "m", mode: "full-access" } });
  const e = engine(SCRIPTED_CAPABILITIES, undefined, { mode: "auto" });
  const h = await setup([], { backend: e.backend, store });
  await h.start();
  expect(await store.load("k")).toEqual({ handle: "h", settings: { model: "m", mode: "auto" } });
});

it("denies the one call whose policy throws or gives no verdict, and goes on", async () => {
  const failures: string[] = [];
  const logger = {
    ...noopLogger,
    error: (event: string) => {
      failures.push(event);
    },
  };
  const verdicts: (() => PolicyVerdict)[] = [
    () => {
      throw new Error("down");
    },
    () => JSON.parse('{"verdict":"yes"}'),
    () => JSON.parse("null"),
    () => ({ verdict: "allow" }),
  ];
  const call = { tool: calls["engine shell"], ask: true };
  const h = await setup([], {
    backend: scripted([call, call, call, call]),
    policy: () => {
      const next = verdicts.shift();
      return next ? next() : { verdict: "ask" };
    },
    logger,
  });
  await h.start();
  const message = "Not run: the app could not check whether this is allowed.";
  expect(h.seen.flatMap((b) => (b.type === "request_closed" ? [b.decision] : []))).toEqual([
    ...Array.from({ length: 3 }, () => ({ kind: "deny", message })),
    { kind: "allow", scope: "once" },
  ]);
  expect(failures).toEqual(Array.from({ length: 3 }, () => "session.policy_failed"));
  expect(h.manager.phase("k")).toBe("idle");
});

it("asks the person when the policy's answer does not reach the engine", async () => {
  const e = engine(SCRIPTED_CAPABILITIES, () => ({ status: "refused", reason: "rejected" }));
  const h = await setup([], { backend: e.backend, policy: denyAll });
  await h.start();
  const request = { kind: "permission", requestKey: "r", offered: ["deny"] } as const;
  e.emit({ type: "request_open", request });
  await h.clock.advance(0);
  expect(h.seen.at(-1)).toEqual({ type: "request_open", request });
  expect(h.manager.phase("k")).toBe("needs_input");
});

it("asks the policy again when the mode changed while it was thinking", async () => {
  const asked: string[] = [];
  const first = Promise.withResolvers<void>();
  const slow: PermissionPolicy = async (req, ctx) => {
    asked.push(ctx.settings.mode ?? "");
    if (asked.length === 1) await first.promise;
    return standardModes().policy(req, ctx);
  };
  const h = await setup([], {
    modes: standardModes().modes,
    policy: slow,
    backend: scripted([{ tool: calls["app unmarked"], ask: true }]),
    specFor: () => spec(),
  });
  await h.start();
  await h.manager.dispatch("k", { op: "configure", settings: { mode: "read" } });
  first.resolve();
  await h.clock.advance(0);
  expect(asked).toEqual(["auto", "read"]);
  expect(outcome(h.seen)).toBe("refused");

  // The same with an engine's own mode, whose report waits behind the request.
  const own: string[] = [];
  const thinking = Promise.withResolvers<void>();
  const e = engine(SCRIPTED_CAPABILITIES, undefined, { mode: "plan" });
  const other = await setup([], {
    backend: e.backend,
    policy: async (_req, ctx) => {
      own.push(ctx.settings.mode ?? "");
      await thinking.promise;
      return { verdict: "ask" };
    },
  });
  await other.start();
  e.emit({
    type: "request_open",
    request: { kind: "permission", requestKey: "r", offered: ["deny"] },
  });
  await other.clock.advance(0);
  e.emit(left);
  thinking.resolve();
  await other.clock.advance(0);
  expect(own).toEqual(["plan", "acceptEdits"]);
});

it("starts once more without the saved settings an engine rejects, keeping the host's mode", async () => {
  const warnings: string[] = [];
  const logger = {
    ...noopLogger,
    warn: (event: string) => {
      warnings.push(event);
    },
  };
  const store = memorySessionStore();
  await store.save("k", { handle: "h", settings: { model: "gone", mode: "read" } });
  const backend = createScriptedBackend({
    capabilities: HOSTED,
    scripts: [{ exit: { reason: "spec_rejected" } }, {}],
    history: { h: [] },
  });
  const h = await setup([], { ...standardModes(), backend, store, logger });
  await h.start();
  expect(backend.starts.map((s) => s.settings)).toEqual([
    { model: "gone", mode: "default" },
    { mode: "default" },
  ]);
  expect(h.seen[0]).toMatchObject({ type: "session_ready", settings: { mode: "read" } });
  expect(h.seen.some((b) => b.type === "session_exited")).toBe(false);
  expect(warnings).toEqual(["session.start_rejected"]);
  expect(await store.load("k")).toEqual({ handle: "h", settings: { mode: "read" } });
});

it.each([
  ["model", 1, { mode: "read-only" }],
  ["mode", 2, undefined],
] as const)(
  "starts without less than the engine rejects: the %s",
  async (gone, rejections, kept) => {
    const store = memorySessionStore();
    const settings = { model: "gone", mode: "read-only" };
    await store.save("k", { handle: "h", settings });
    const rejected = { exit: { reason: "spec_rejected" } } as const;
    const backend = createScriptedBackend({
      capabilities: SCRIPTED_CAPABILITIES,
      scripts: [...Array.from({ length: rejections }, () => rejected), {}],
      history: { h: [] },
    });
    const h = await setup([], { backend, store });
    await h.start();
    expect(backend.starts.map((s) => s.settings)).toEqual(
      [settings, { mode: "read-only" }, {}].slice(0, rejections + 1),
    );
    expect(h.seen.some((b) => b.type === "session_exited")).toBe(false);
    expect(h.seen.filter((b) => b.type === "notice")).toEqual(
      gone === "mode" ? [{ type: "notice", notice: { kind: "mode_not_offered" } }] : [],
    );
    expect(await store.load("k")).toEqual({ handle: "h", ...(kept ? { settings: kept } : {}) });
  },
);

const thinking: PermissionPolicy = () => new Promise(() => {});
const shell = { tool: calls["engine shell"], ask: true };

it("denies the one call whose policy takes too long and goes on", async () => {
  const h = await setup([], {
    backend: scripted([shell]),
    policy: thinking,
    policyTimeoutMs: 40,
    requestTimeoutMs: {},
  });
  await h.start();
  await h.clock.advance(39);
  expect(h.seen.some((b) => b.type === "request_open")).toBe(false);
  await h.clock.advance(1);
  expect(outcome(h.seen)).toBe("refused");
  expect(h.manager.phase("k")).toBe("idle");
});

it.each(["interrupt", "stop"] as const)(
  "opens nothing and goes on after an %s while the policy is thinking",
  async (how) => {
    const phases: string[] = [];
    let policy = thinking;
    const h = await setup([], {
      backend: createScriptedBackend({
        capabilities: HOSTED,
        scripts: [{ turns: [{ steps: [shell] }, { steps: [shell] }] }],
      }),
      policy: (req, ctx) => policy(req, ctx),
      onPhase: (_key, phase) => phases.push(phase),
    });
    await h.start();
    const done =
      how === "stop" ? h.manager.stop("k") : h.manager.dispatch("k", { op: "interrupt" });
    await h.clock.advance(0);
    await done;
    expect(h.seen.filter((b) => b.type.startsWith("request_"))).toEqual([]);
    expect(h.seen.find((b) => b.type === "turn_ended")).toMatchObject({ outcome: "interrupted" });
    expect(phases).not.toContain("needs_input");
    policy = () => ({ verdict: "allow" });
    expect(await h.start("two")).toMatchObject({ status: "ok" });
    expect(outcome(h.seen)).toBe("runs");
  },
);

it("keeps what the person chose through a crash", async () => {
  const h = await setup([{ turns: [{ steps: [{ wait: 5 }, { crash: "lost" }] }] }, {}]);
  await h.start();
  await h.manager.dispatch("k", { op: "configure", settings: { model: "m", effort: "high" } });
  await h.clock.advance(5);
  expect(h.backend.starts.map((s) => s.settings)).toEqual([{}, { model: "m", effort: "high" }]);
});
