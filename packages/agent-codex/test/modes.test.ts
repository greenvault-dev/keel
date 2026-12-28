import { checkEventInvariants } from "@keel-kit/agent-conformance";
import type { AgentEventBody, Settings, StartSpec } from "@keel-kit/agent-contract";
import { type ChildLike, type Spawner, writeJsonLine } from "@keel-kit/agent-stdio";
import type { Json, JsonObject } from "@keel-kit/base";
import { systemIds } from "@keel-kit/base";
import { fakeClock } from "@keel-kit/base/testing/clock";
import { expect, it, vi } from "vitest";
import { backend } from "../src/backend.ts";
import { offeredModes, threadState, updateParams } from "../src/modes.ts";
import { record, string } from "../src/protocol.ts";

const readOnly = { type: "readOnly", networkAccess: false };
const profiles: Record<string, JsonObject> = {
  ":read-only": readOnly,
  ":workspace": { type: "workspaceWrite", writableRoots: [], networkAccess: false },
  ":danger-full-access": { type: "dangerFullAccess" },
};
const PRESETS = { data: [{ mode: "plan" }, { mode: "default" }] };
const never = { approvalPolicy: "never", sandboxPolicy: { type: "dangerFullAccess" } };

/** An app-server that keeps one thread's settings as the pinned engine was seen to. */
function engine(own: JsonObject = {}, presets: Json = PRESETS, ownRoots: readonly string[] = []) {
  let thread: JsonObject = {
    model: "m",
    approvalPolicy: "on-request",
    sandboxPolicy: readOnly,
    collaborationMode: { mode: "default" },
    ...own,
  };
  // The workspace profile takes the person's own writable roots with it.
  const { writableRoots = [...ownRoots] } = record(own["sandboxPolicy"]);
  const sent: { method: string; params: JsonObject }[] = [];
  let out: ((text: string) => void) | undefined;
  const write = (v: Json) => writeJsonLine({ write: (t) => (out?.(t), true), end() {} }, v);
  function update(change: JsonObject) {
    const { permissions, collaborationMode, threadId: _, ...rest } = change;
    const { model, reasoning_effort: effort } = record(record(collaborationMode)["settings"]);
    const before = JSON.stringify(thread);
    thread = {
      ...thread,
      ...rest,
      ...(permissions
        ? {
            sandboxPolicy: {
              ...profiles[string(permissions)],
              ...(permissions === ":workspace" ? { writableRoots } : {}),
            },
          }
        : {}),
      ...(collaborationMode
        ? { collaborationMode, model: model ?? "", effort: effort ?? null }
        : {}),
    };
    if (JSON.stringify(thread) !== before)
      write({
        method: "thread/settings/updated",
        params: { threadId: "thread", threadSettings: thread },
      });
  }
  function answer(method: string, params: JsonObject): Json {
    if (method === "collaborationMode/list") return presets;
    if (method === "turn/start") return { turn: { id: "turn", status: "inProgress" } };
    if (!/^thread\/(start|resume|fork)$/.test(method)) return {};
    const { sandboxPolicy: sandbox, effort: reasoningEffort, ...rest } = thread;
    return {
      thread: { id: "thread" },
      ...rest,
      sandbox: sandbox ?? null,
      reasoningEffort: reasoningEffort ?? null,
      model: params["model"] ?? thread["model"] ?? null,
    };
  }
  const exits = new Set<() => void>();
  const child: ChildLike = {
    stdout: {
      onData(cb) {
        out = cb;
        return () => {};
      },
    },
    stderr: { onData: () => () => {} },
    stdin: {
      write(text) {
        const { id, method, params } = record(JSON.parse(text));
        const name = string(method),
          given = record(params);
        sent.push({ method: name, params: given });
        if (id !== undefined)
          queueMicrotask(() => {
            write({ id, result: answer(name, given) });
            if (name === "thread/settings/update") update(given);
          });
        return true;
      },
      end: () => {
        for (const cb of exits) cb();
      },
    },
    onExit: (cb) => void exits.add(() => cb(0, null)),
    onGone() {},
    kill: () => {
      for (const cb of exits) cb();
    },
  };
  const spawner: Spawner = { spawn: () => Promise.resolve(child) };
  return {
    spawner,
    update,
    params: (method: string) => sent.filter((s) => s.method === method).map((s) => s.params),
    turn(status: "started" | "completed") {
      write({ method: "turn/" + status, params: { turn: { id: "turn", status } } });
    },
  };
}
async function open(
  e: ReturnType<typeof engine>,
  settings?: Settings,
  o: { unrestricted?: boolean; resume?: string; models?: readonly string[] } = {},
) {
  const events: AgentEventBody[] = [];
  const spec: StartSpec = {
    cwd: ".",
    env: "inherit",
    plugins: "inherit",
    tools: "inherit",
    mcp: "inherit",
    settingSources: "inherit",
    writeFence: "none",
    ...(settings ? { settings } : {}),
    ...(o.resume ? { resume: o.resume } : {}),
  };
  const session = backend(
    {
      spawner: e.spawner,
      env: {},
      unrestricted: o.unrestricted ?? false,
      ...(o.models ? { models: o.models } : {}),
    },
    () => "fixture",
  ).start(spec, { clock: fakeClock(), ids: systemIds, emit: (b) => events.push(b) });
  await vi.waitFor(() => expect(events.length).toBeGreaterThan(0));
  await Promise.resolve();
  return {
    events,
    ready: events.find((b) => b.type === "session_ready"),
    notices: () => events.filter((b) => b.type === "notice"),
    last: () => events.findLast((b) => b.type === "settings"),
    async configure(change: Settings) {
      const r = session.dispatch({ op: "configure", settings: change });
      return r.status === "pending" ? await r.settled : r;
    },
    async send() {
      const r = session.dispatch({
        op: "send",
        clientId: "c",
        content: [{ type: "text", text: "Go" }],
      });
      return r.status === "pending" ? await r.settled : r;
    },
  };
}

const read = (approvalPolicy: Json, sandboxPolicy: JsonObject, mode = "default") =>
  threadState({ model: "m", approvalPolicy, sandboxPolicy, collaborationMode: { mode } });

it("reads back every token it sets, and names what no token describes custom", () => {
  for (const mode of offeredModes(PRESETS, true)) {
    const set = updateParams({ mode }, { model: "m" });
    const state = threadState({
      ...set,
      model: "m",
      approvalsReviewer: "auto_review",
      sandboxPolicy: profiles[string(set["permissions"])] ?? {},
    });
    expect(state).toEqual({ settings: { model: "m", mode }, unchecked: mode === "full-access" });
  }
  const roots = { type: "workspaceWrite", writableRoots: ["/x"], networkAccess: true };
  expect(read("on-request", roots).settings.mode).toBe("auto");
  for (const state of [
    read("never", readOnly),
    read({ granular: {} }, readOnly),
    read("untrusted", { type: "dangerFullAccess" }),
    read("on-request", roots, "plan"),
    read("on-request", { type: "readOnly", networkAccess: true }),
    read("on-request", { ...roots, writableRoots: ["/x", "/"] }),
  ])
    expect(state).toMatchObject({ settings: { mode: "custom" }, unchecked: false });
  for (const state of [
    read("never", { type: "dangerFullAccess" }, "plan"),
    read("on-request", { type: "dangerFullAccess" }),
  ])
    expect(state).toMatchObject({ settings: { mode: "custom" }, unchecked: true });
});

it("leaves the start to the person's settings and offers only what holds", async () => {
  const e = engine();
  const s = await open(e);
  expect(e.params("thread/start")).toEqual([{ cwd: "." }]);
  expect(e.params("thread/settings/update")).toEqual([]);
  expect(s.ready).toMatchObject({
    settings: { model: "m", mode: "read-only" },
    offers: { modes: ["plan", "read-only", "auto"] },
  });
  const plain = await open(engine({}, { data: [{ mode: "default" }] }), undefined, {
    unrestricted: true,
  });
  expect(plain.ready?.offers?.modes).toEqual(["read-only", "auto", "full-access"]);
  for (const settings of [{ mode: "acceptEdits" }, { effort: "huge" }]) {
    const refused = await open(engine(), settings);
    expect(refused.events).toMatchObject([{ type: "session_exited", reason: "spec_rejected" }]);
  }
});

it("starts in the named mode, before the first turn", async () => {
  const s = await open(engine(never), { mode: "plan", effort: "low" });
  expect(s.ready?.settings).toEqual({ model: "m", effort: "low", mode: "plan" });
  expect(s.notices()).toEqual([]);
  const kept = await open(
    engine({ approvalPolicy: "never" }),
    { mode: "custom" },
    { resume: "thread" },
  );
  expect(kept.ready?.settings.mode).toBe("custom");
});

it("starts as custom when the person's workspace is the whole disk, even with auto named", async () => {
  const disk = { type: "workspaceWrite", writableRoots: ["/"] };
  for (const [own, settings] of [
    [{ sandboxPolicy: disk }, undefined],
    [{ approvalPolicy: "never", sandboxPolicy: disk }, { mode: "auto" }],
  ] as const) {
    const s = await open(engine(own), settings);
    expect(s.events).toMatchObject([{ type: "session_ready", settings: { mode: "custom" } }]);
  }
});

it("leaves the mode without checks for read-only when the workspace is the whole disk", async () => {
  for (const settings of [undefined, { mode: "full-access" }]) {
    const s = await open(engine(never, PRESETS, ["/"]), settings);
    expect(s.events).toMatchObject([
      { type: "session_ready", settings: { mode: "read-only" } },
      { type: "notice", notice: { kind: "mode_not_offered" } },
    ]);
  }
  const e = engine({}, PRESETS, ["/"]);
  const s = await open(e);
  e.update(never);
  await vi.waitFor(() => expect(s.notices()).toHaveLength(1));
  expect(s.events.filter((b) => b.type === "settings")).toEqual([]);
  expect(e.params("thread/settings/update")).toMatchObject([
    { permissions: ":workspace" },
    { permissions: ":read-only" },
  ]);
});

it("moves a thread off a model the app no longer lists, before the first turn", async () => {
  const e = engine({ model: "retired" });
  const s = await open(e, undefined, { resume: "thread", models: ["first", "second"] });
  expect(s.events).toMatchObject([{ type: "session_ready", settings: { model: "first" } }]);
  expect(e.params("thread/settings/update")).toEqual([{ threadId: "thread", model: "first" }]);
  const kept = engine({ model: "second" });
  await open(kept, undefined, { resume: "thread", models: ["first", "second"] });
  expect(kept.params("thread/settings/update")).toEqual([]);
});

it("leaves the mode without checks at a start, at a resume and when it is reported later", async () => {
  const starts = [
    { own: never },
    { own: never, o: { resume: "thread" } },
    { own: { ...never, approvalPolicy: "on-request" } },
    { settings: { mode: "full-access" } },
  ];
  for (const { own, settings, o } of starts) {
    const s = await open(engine(own), settings, o);
    expect(s.ready?.settings.mode).toBe("auto");
    expect(s.notices()).toEqual([{ type: "notice", notice: { kind: "mode_not_offered" } }]);
    expect(checkEventInvariants(s.events)).toEqual([]);
  }
  const allowed = await open(engine(never), undefined, { unrestricted: true });
  expect(allowed.ready?.settings.mode).toBe("full-access");
  expect(allowed.notices()).toEqual([]);

  const e = engine();
  const s = await open(e);
  e.update({ ...never, model: "other" });
  await vi.waitFor(() => expect(s.notices()).toHaveLength(1));
  expect(s.last()).toEqual({ type: "settings", settings: { model: "other", mode: "auto" } });
});

it.each<[Settings, string]>([
  [{ mode: "nope" }, "settings.mode: nope is not one of the modes plan, read-only, auto"],
  [{ effort: "nope" }, "settings.effort: nope is not one of the efforts low, medium, high"],
])("says why it does not start with %o", async (settings, message) => {
  const { events } = await open(engine(), settings);
  expect(events).toMatchObject([{ type: "session_exited", reason: "spec_rejected", message }]);
});

it("changes between turns at once and during a turn from the next one", async () => {
  const e = engine();
  const s = await open(e);
  expect((await s.configure({ mode: "plan" })).status).toBe("ok");
  await vi.waitFor(() =>
    expect(s.last()).toEqual({ type: "settings", settings: { model: "m", mode: "plan" } }),
  );
  await s.send();
  expect(Object.keys(e.params("turn/start")[0] ?? {})).toEqual([
    "threadId",
    "input",
    "clientUserMessageId",
  ]);
  e.turn("started");
  await s.configure({ mode: "auto", effort: "high" });
  await vi.waitFor(() =>
    expect(s.last()).toEqual({
      type: "settings",
      settings: { model: "m", mode: "plan" },
      pending: { mode: "auto", effort: "high" },
    }),
  );
  expect(e.params("thread/settings/update").at(-1)).toMatchObject({
    collaborationMode: { mode: "default", settings: { model: "m", reasoning_effort: "high" } },
  });
  e.turn("completed");
  expect(s.last()).toEqual({
    type: "settings",
    settings: { model: "m", effort: "high", mode: "auto" },
  });
  await s.configure({ model: "other" });
  expect(e.params("thread/settings/update").at(-1)).toEqual({ threadId: "thread", model: "other" });
  for (const mode of ["custom", "full-access"])
    expect(await s.configure({ mode })).toEqual({ status: "refused", reason: "rejected" });
  expect(checkEventInvariants(s.events)).toEqual([]);
});
