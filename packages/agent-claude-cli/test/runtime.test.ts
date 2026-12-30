import { readFileSync } from "node:fs";
import { CLAUDE_TOOLS, modes, offeredModes, unaskedTools } from "@keel-kit/agent-claude-wire";
import { fixtureHandle, fixtureSpec } from "@keel-kit/agent-claude-wire/testing";
import {
  checkEventInvariants,
  checkSnapshot,
  createReplaySpawner,
  type RecordedLine,
} from "@keel-kit/agent-conformance";
import type { AgentEventBody, StartSpec } from "@keel-kit/agent-contract";
import { type Json, systemClock, systemIds } from "@keel-kit/base";
import { readPin } from "@keel-kit/cli-pin";
import { expect, it } from "vitest";
import { backend } from "../src/backend.ts";
import { buildArgv, pin } from "../src/index.ts";
import { type Observation, snapshot } from "../src/probe.ts";
import { claudeDialect } from "../src/testing.ts";

it("checks observed binary, catalog, generated controls and capture against one pin", () => {
  const observation: Observation = JSON.parse(
    readFileSync(new URL("observation.json", import.meta.url), "utf8"),
  );
  const { version } = readPin(pin);
  expect(observation.version).toBe(version);
  expect(readFileSync(new URL("plain.json", import.meta.url), "utf8")).toContain(version);
  expect(observation.tools.filter((name) => !CLAUDE_TOOLS.some((t) => t.name === name))).toEqual(
    [],
  );
  expect(observation).toMatchObject({
    modes: offeredModes({ unrestricted: true }),
    uncheckedNeedsFlag: true,
    denied: true,
    inproc: true,
  });
  expect(
    checkSnapshot({
      file: new URL("../contract.json", import.meta.url),
      live: snapshot(observation),
      env: {},
    }),
  ).toEqual({ ok: true, value: { written: false } });
});
it("replays scrubbed interactive engine frames through the adapter", async () => {
  const { lines }: { lines: RecordedLine[] } = JSON.parse(
    readFileSync(new URL("plain.json", import.meta.url), "utf8"),
  );
  const b = backend(
    {
      entrypoint: "fixture",
      spawner: createReplaySpawner(() => ({ lines, dialect: claudeDialect })),
    },
    () => "replay",
  );
  const events: unknown[] = [];
  const done = Promise.withResolvers<string>();
  const s = b.start(
    { ...fixtureSpec("plain_turn"), handle: fixtureHandle, mcp: { strict: {} } },
    {
      ids: systemIds,
      clock: systemClock,
      emit(e) {
        events.push(e);
        if (e.type === "session_ready")
          void s.control
            .request("get_settings", {})
            .then(() =>
              s.dispatch({ op: "send", clientId: "c", content: [{ type: "text", text: "ping" }] }),
            );
        if (e.type === "turn_ended") done.resolve(e.outcome);
        if (e.type === "session_exited") done.resolve(e.reason);
      },
    },
  );
  expect(await done.promise).toBe("completed");
  await s.stop();
  expect(checkEventInvariants(events)).toEqual([]);
});
it("keeps inherit clean, sends explicit empty selectors and keeps MCP secrets off argv", () => {
  const s = fixtureSpec("plain_turn");
  const base = buildArgv(s);
  for (const flag of [
    "-p",
    "--tools",
    "--allowedTools",
    "--strict-mcp-config",
    "--setting-sources",
    "--append-system-prompt",
  ])
    expect(base).not.toContain(flag);
  const args = buildArgv({
    ...s,
    tools: { only: { allow: [] } },
    settingSources: [],
    mcp: {
      strict: {
        example: {
          transport: "http",
          url: "https://example.com",
          headers: { authorization: "private" },
        },
      },
    },
    limits: { maxTurns: 1 },
    systemPromptAppend: "extra",
  });
  expect(args.slice(base.length)).toEqual([
    "--setting-sources",
    "",
    "--strict-mcp-config",
    "--await-initialize",
    "--append-system-prompt",
    "extra",
    "--max-turns",
    "1",
    "--tools",
    "",
  ]);
});
const status = (permissionMode: string): RecordedLine => ({
  dir: "in",
  value: { type: "system", subtype: "status", status: null, permissionMode },
});
function control(id: string, request: Json, response: Json): RecordedLine[] {
  return [
    { dir: "out", value: { type: "control_request", request_id: id, request } },
    {
      dir: "in",
      value: {
        type: "control_response",
        response: { subtype: "success", request_id: id, response },
      },
    },
  ];
}
const setMode = (mode: string) =>
  control(mode, { subtype: "set_permission_mode", mode }, { mode }).concat(status(mode));
async function start(
  mode: string,
  lines: RecordedLine[],
  o: { unrestricted?: boolean; settings?: NonNullable<StartSpec["settings"]> } = {},
) {
  const events: AgentEventBody[] = [];
  const ready = Promise.withResolvers<void>();
  const spawner = createReplaySpawner(() => ({
    lines: [
      ...control("init", { subtype: "initialize" }, { current_permission_mode: mode }),
      ...lines,
    ],
    dialect: claudeDialect,
  }));
  const session = backend(
    { entrypoint: "fixture", spawner, unrestricted: o.unrestricted === true },
    () => "replay",
  ).start(
    { ...fixtureSpec("plain_turn"), ...(o.settings ? { settings: o.settings } : {}) },
    {
      ids: systemIds,
      clock: systemClock,
      emit(e) {
        events.push(e);
        if (e.type === "session_ready") ready.resolve();
        if (e.type === "session_exited") ready.reject(new Error(e.reason));
      },
    },
  );
  await ready.promise;
  return { events, session };
}
async function choose(session: Awaited<ReturnType<typeof start>>["session"], mode: string) {
  const outcome = session.dispatch({ op: "configure", settings: { mode } });
  return outcome.status === "pending" ? outcome.settled : outcome;
}
it("maps each mode to the engine's argument and back", async () => {
  for (const mode of modes) {
    const s = { ...fixtureSpec("plain_turn"), settings: { mode } };
    const args = buildArgv(s, { unrestricted: true });
    expect(args).toContain("--allow-dangerously-skip-permissions");
    expect(args[args.indexOf("--permission-mode") + 1]).toBe(mode);
    const { events, session } = await start("dontAsk", setMode(mode), { unrestricted: true });
    expect(events[0]).toMatchObject({ settings: { mode: "dontAsk" }, offers: { modes } });
    expect(await choose(session, mode)).toMatchObject({ status: "ok" });
    expect(events.slice(1)).toEqual([{ type: "settings", settings: { mode } }]);
    await session.stop();
  }
});
it("adds the ask rules of a deciding host to the app's settings", () => {
  const s = { ...fixtureSpec("plain_turn"), hostPolicy: true };
  const args = buildArgv(s, { settings: { language: "de" } });
  expect(JSON.parse(args[args.indexOf("--settings") + 1] ?? "")).toEqual({
    language: "de",
    permissions: { ask: [...unaskedTools] },
  });
});
async function hostExit(settingSources: StartSpec["settingSources"]) {
  const done = Promise.withResolvers<AgentEventBody>();
  const b = backend(
    { entrypoint: "fixture", spawner: createReplaySpawner(() => ({ lines: [] })) },
    () => undefined,
  );
  b.start(
    { ...fixtureSpec("plain_turn"), hostPolicy: true, settingSources },
    { ids: systemIds, clock: systemClock, emit: done.resolve },
  );
  return done.promise;
}
it("starts a deciding host only without the person's settings and says why", async () => {
  const refused = {
    reason: "spec_rejected",
    message: expect.stringContaining("settingSources: []"),
  };
  expect(await hostExit("inherit")).toMatchObject(refused);
  expect(await hostExit(["user"])).toMatchObject(refused);
  // Past the check: this backend has no engine.
  expect(await hostExit([])).toMatchObject({ reason: "engine_mismatch" });
});
it("reports a mode the engine changed by itself, once", async () => {
  const { events, session } = await start("plan", [
    ...setMode("acceptEdits"),
    status("default"),
    status("default"),
  ]);
  await choose(session, "acceptEdits");
  expect(events.filter((e) => e.type === "settings").map((e) => e.settings.mode)).toEqual([
    "acceptEdits",
    "default",
  ]);
  await session.stop();
});
it("leaves the mode without checks unless the app allowed it", async () => {
  const notice = { type: "notice", notice: { kind: "mode_not_offered" } };
  const unchecked = { settings: { mode: "bypassPermissions" } };
  const args = buildArgv({ ...fixtureSpec("plain_turn"), ...unchecked });
  expect(args[args.indexOf("--permission-mode") + 1]).toBe("default");
  expect(args).not.toContain("--allow-dangerously-skip-permissions");
  const own = await start("bypassPermissions", setMode("default"));
  const asked = await start("default", [], unchecked);
  for (const { events, session } of [own, asked]) {
    expect(events).toMatchObject([{ settings: { mode: "default" } }, notice]);
    expect(await choose(session, "bypassPermissions")).toMatchObject({ status: "refused" });
    const raw = session.control.request("set_permission_mode", { mode: "bypassPermissions" });
    expect(await raw).toMatchObject({ ok: false });
    await session.stop();
  }
  const later = await start("plan", [
    ...setMode("acceptEdits"),
    status("bypassPermissions"),
    ...setMode("default"),
  ]);
  await choose(later.session, "acceptEdits");
  await new Promise((done) => setTimeout(done));
  expect(later.events.slice(1)).toEqual([
    { type: "settings", settings: { mode: "acceptEdits" } },
    notice,
    { type: "settings", settings: { mode: "default" } },
  ]);
  await later.session.stop();
});
const agentCall: RecordedLine = {
  dir: "in",
  value: {
    type: "control_request",
    request_id: "ask",
    request: {
      subtype: "can_use_tool",
      tool_name: "Bash",
      tool_use_id: "call",
      agent_id: "a",
      input: {},
    },
  },
};
/** A subagent's shell call as the engine sends it, inside the call that started the subagent. */
const agentFrames: RecordedLine[] = [
  ["main", null, { type: "tool_use", id: "agent", name: "Agent", input: {} }],
  ["sub", "agent", { type: "tool_use", id: "call", name: "Bash", input: {} }],
].map(([id, parent, block]) => ({
  dir: "in",
  value: {
    type: "assistant",
    parent_tool_use_id: parent ?? null,
    message: { id: id ?? null, content: [block ?? null] },
  },
}));
const over: RecordedLine = { dir: "in", value: { type: "result", subtype: "success" } };
const userTurn = (text: string): RecordedLine => ({
  dir: "out",
  value: {
    type: "user",
    message: { role: "user", content: [{ type: "text", text }] },
    parent_tool_use_id: null,
  },
});
it("keeps a subagent's question open after the answer and passes the reply on", async () => {
  const { events, session } = await start("default", [
    userTurn("go"),
    ...agentFrames,
    agentCall,
    over,
    {
      dir: "out",
      value: {
        type: "control_response",
        response: {
          subtype: "success",
          request_id: "ask",
          response: { behavior: "deny", message: "No", toolUseID: "call" },
        },
      },
    },
    {
      dir: "in",
      value: {
        type: "user",
        parent_tool_use_id: "agent",
        message: {
          content: [{ type: "tool_result", tool_use_id: "call", is_error: true, content: "No" }],
        },
      },
    },
    over,
  ]);
  session.dispatch({ op: "send", clientId: "c", content: [{ type: "text", text: "go" }] });
  await new Promise((done) => setTimeout(done));
  expect(events.at(-1)).toMatchObject({ type: "turn_ended", outcome: "completed" });
  expect(events.filter((e) => e.type === "request_closed")).toEqual([]);
  const decision = { kind: "deny", message: "No" } as const;
  expect(session.dispatch({ op: "respond", requestKey: "ask", decision })).toEqual({
    status: "ok",
  });
  await new Promise((done) => setTimeout(done));
  expect(events.slice(-4)).toMatchObject([
    { type: "turn_started" },
    { type: "request_closed", requestKey: "ask", how: "answered" },
    { type: "item_final", status: "denied" },
    { type: "turn_ended" },
  ]);
  expect(checkEventInvariants(events)).toEqual([]);
  await session.stop();
});
it("ends the turn itself when an interrupt finds only a subagent at work", async () => {
  const { events, session } = await start("default", [
    userTurn("go"),
    over,
    agentCall,
    {
      dir: "out",
      value: { type: "control_request", request_id: "stop", request: { subtype: "interrupt" } },
    },
    { dir: "in", value: { type: "control_cancel_request", request_id: "ask" } },
    {
      dir: "in",
      value: {
        type: "control_response",
        response: { subtype: "success", request_id: "stop", response: { still_queued: [] } },
      },
    },
  ]);
  session.dispatch({ op: "send", clientId: "c", content: [{ type: "text", text: "go" }] });
  await new Promise((done) => setTimeout(done));
  const stopping = session.dispatch({ op: "interrupt" });
  expect(await (stopping.status === "pending" ? stopping.settled : stopping)).toMatchObject({
    status: "ok",
  });
  expect(events.slice(-2)).toMatchObject([
    { type: "request_closed", how: "cancelled" },
    { type: "turn_ended", outcome: "interrupted" },
  ]);
  expect(checkEventInvariants(events)).toEqual([]);
  await session.stop();
});
it("takes one waiting message back and gives the next one its turn", async () => {
  const { events, session } = await start("default", [
    userTurn("go"),
    over,
    userTurn("later"),
    over,
  ]);
  const send = (text: string) =>
    session.dispatch({ op: "send", clientId: text, content: [{ type: "text", text }] });
  send("go");
  expect([send("never"), send("later")]).toMatchObject([
    { delivery: "queued" },
    { delivery: "queued" },
  ]);
  const withdraw = { op: "withdraw", clientId: "never" } as const;
  expect(session.dispatch(withdraw)).toEqual({ status: "ok", delivery: "withdrawn" });
  expect(session.dispatch(withdraw)).toMatchObject({ status: "refused" });
  await new Promise((done) => setTimeout(done));
  expect(events.flatMap((e) => (e.type === "turn_started" ? [...e.clientIds] : []))).toEqual([
    "go",
    "later",
  ]);
  expect(checkEventInvariants(events)).toEqual([]);
  await session.stop();
});
it.each<[string, Partial<StartSpec>, string]>([
  ["a mode that does not exist", { settings: { mode: "nope" } }, "settings.mode: nope"],
  ["an effort that does not exist", { settings: { effort: "nope" } }, "settings.effort: nope"],
  ["a handle of another backend", { resume: "thread-1" }, "another backend"],
  ["a handle without a session", { resume: fixtureHandle }, "no saved session"],
])("says why it does not start with %s", async (_, spec, message) => {
  const done = Promise.withResolvers<AgentEventBody>();
  backend(
    {
      entrypoint: "fixture",
      spawner: createReplaySpawner(() => ({ lines: [] })),
      fs: { readText: async () => undefined, list: async () => [] },
    },
    () => "fixture",
  ).start(
    { ...fixtureSpec("plain_turn"), ...spec },
    { ids: systemIds, clock: systemClock, emit: done.resolve },
  );
  expect(await done.promise).toMatchObject({
    reason: "spec_rejected",
    message: expect.stringContaining(message),
  });
});
it("rejects policy bypass before resolving or spawning the engine", async () => {
  let resolved = false;
  const b = backend(
    {
      entrypoint: "fixture",
      settings: { permissions: { allow: ["Bash"] } },
      spawner: createReplaySpawner(() => ({ lines: [] })),
    },
    () => {
      resolved = true;
      return "fixture";
    },
  );
  const done = Promise.withResolvers<string>();
  b.start(fixtureSpec("plain_turn"), {
    ids: systemIds,
    clock: systemClock,
    emit(e) {
      if (e.type === "session_exited") done.resolve(e.reason);
    },
  });
  expect(await done.promise).toBe("spec_rejected");
  expect(resolved).toBe(false);
});
