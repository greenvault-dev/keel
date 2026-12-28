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
          appTool("send", { askFirst: true }),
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

it("changes an app's own mode within a turn and keeps it in the next manager", async () => {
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
  const h = await setup([], {
    modes,
    backend: scripted([]),
    specFor: () => spec({ mode: "default" }),
  });
  expect(await h.start()).toMatchObject({ reason: "unsupported" });
  expect(h.seen).toMatchObject([{ type: "session_exited", reason: "spec_rejected" }]);
});

/** An engine that starts at once, records what it is told and says what the test emits. */
function engine(capabilities: Capabilities, answer: () => Settled = () => ({ status: "ok" })) {
  const commands: AgentCommand[] = [];
  let emit: ((b: AgentEventBody) => void) | undefined;
  const backend: AgentBackend = {
    id: "engine",
    capabilities: () => capabilities,
    start({ settings = {} }, deps) {
      emit = (b) => deps.emit(b);
      emit({ type: "session_ready", handle: "h", settings });
      return {
        dispatch(c) {
          commands.push(c);
          return c.op === "configure" ? answer() : { status: "ok" };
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
  expect(await store.load("k")).toEqual({ handle: "h" });
  await h.manager.dispatch("k", { op: "configure", settings: { model: "m", mode: "plan" } });
  e.emit(left);
  await h.clock.advance(0);
  expect(await store.load("k")).toEqual({
    handle: "h",
    settings: { model: "m", mode: "acceptEdits" },
  });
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
  expect(warnings).toEqual(["session.settings_rejected"]);
  expect(await store.load("k")).toEqual({ handle: "h", settings: { mode: "read" } });
});

it("keeps what the person chose through a crash", async () => {
  const h = await setup([{ turns: [{ steps: [{ wait: 5 }, { crash: "lost" }] }] }, {}]);
  await h.start();
  await h.manager.dispatch("k", { op: "configure", settings: { model: "m", effort: "high" } });
  await h.clock.advance(5);
  expect(h.backend.starts.map((s) => s.settings)).toEqual([{}, { model: "m", effort: "high" }]);
});
