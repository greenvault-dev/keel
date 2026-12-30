import type { AgentEventBody } from "@keel-kit/agent-contract";
import {
  createScriptedBackend,
  SCRIPTED_CAPABILITIES,
} from "@keel-kit/agent-contract/testing/backend";
import { fakeClock } from "@keel-kit/base/testing/clock";
import { createSink } from "@keel-kit/event-log";
import { expect, it } from "vitest";
import { allowTools, createDeltaCoalescer, denyAll } from "../src/index.ts";
import { agentLogRoute } from "../src/log-route.ts";
import { memorySessionStore } from "../src/testing/session-store.ts";
import { permission, send, setup } from "./setup.ts";

it("saves the mint before ready and resumes after idle with one cached sink", async () => {
  let beforeStart: string | undefined;
  const store = memorySessionStore();
  const backend = createScriptedBackend({ scripts: [{}], capabilities: SCRIPTED_CAPABILITIES });
  const h = await setup([], {
    store: {
      load: (k) => store.load(k),
      async save(k, record) {
        if (backend.starts.length === 0) beforeStart = record.handle;
        await store.save(k, record);
      },
    },
    backend,
  });
  const op = h.manager.dispatch("k", send("one"));
  await h.clock.advance(0);
  expect(await op).toMatchObject({ delivery: "started" });
  const handle = backend.starts[0]?.handle;
  expect(beforeStart).toBe(handle);
  expect(handle).toBeTruthy();
  expect(await store.load("k")).toEqual({ handle });
  await h.clock.advance(100);
  expect(h.manager.phase("k")).toBe("dormant");
  await h.start("two");
  expect(backend.starts[1]?.resume).toBe(handle);
  expect(h.sinks()).toBe(1);
});
it("answers by policy before exposing the request and lands deltas before it", async () => {
  const order: string[] = [];
  const phases: string[] = [];
  const allow = allowTools([{ family: "read" }], denyAll);
  const h = await setup([{ turns: [{ steps: [{ text: "abc" }, permission] }] }], {
    policy: (req, ctx) => {
      order.push("policy");
      return allow(req, ctx);
    },
    taps: [
      (_key, bodies) => {
        for (const b of bodies) order.push(b.type === "request_closed" ? String(b.by) : b.type);
      },
    ],
    onPhase: (_key, phase) => phases.push(phase),
  });
  await h.start();
  expect(phases).not.toContain("needs_input");
  expect(order.filter((t) => ["policy", "request_open", "item_delta"].includes(t))).toEqual([
    "item_delta",
    "policy",
    "request_open",
    "policy",
  ]);
});
it("checks ownership and decisions and stamps a person's answer", async () => {
  const h = await setup([{ turns: [{ steps: [permission] }] }], { ownsRequest: () => true });
  await h.start();
  const requestKey = h.requestKey(),
    decision = { kind: "allow", scope: "once" } as const;
  expect(await h.manager.dispatch("k", { op: "respond", requestKey, decision })).toMatchObject({
    reason: "rejected",
  });
  expect(
    await h.manager.ownerRespond("k", requestKey, { kind: "answer", answers: {} }),
  ).toMatchObject({ reason: "rejected" });
  expect(await h.manager.ownerRespond("k", requestKey, decision)).toEqual({ status: "ok" });
  await h.clock.advance(0);
  expect(h.seen).toContainEqual({
    type: "request_closed",
    requestKey,
    by: "person",
    how: "answered",
    decision,
  });
  expect(await h.manager.ownerRespond("k", requestKey, decision)).toMatchObject({
    reason: "unknown_request",
  });
});
it("expires permissions while questions can remain open indefinitely", async () => {
  const h = await setup([
    {
      turns: [
        {
          steps: [
            permission,
            {
              question: [
                { id: "q", prompt: "What?", allowOther: true, multiSelect: false, options: [] },
              ],
            },
          ],
        },
      ],
    },
  ]);
  await h.start();
  const id = h.requestKey();
  expect(await h.manager.ownerRespond("k", id, { kind: "cancel" })).toMatchObject({
    reason: "unknown_request",
  });
  await h.clock.advance(200);
  expect(h.seen.find((b) => b.type === "request_closed")).toMatchObject({
    how: "expired",
    by: "policy",
    decision: { kind: "deny" },
  });
  expect(h.manager.phase("k")).toBe("needs_input");
  expect(
    await h.manager.dispatch("k", {
      op: "respond",
      requestKey: h.requestKey(),
      decision: { kind: "answer", answers: {} },
    }),
  ).toMatchObject({ reason: "rejected" });
});
it("bounds the queue, withdraws, then rebuilds turn input after failure", async () => {
  const turns: string[] = [];
  const h = await setup([{ turns: [{ steps: [{ wait: 5 }, { fail: "failed" }] }] }], {
    turnFor: (_key, c, tab) => {
      turns.push(c.clientId + "-" + (tab.tabId ?? ""));
      return { context: {} };
    },
  });
  await h.start();
  expect(await h.manager.dispatch("k", send("two"))).toMatchObject({ delivery: "queued" });
  expect(await h.manager.dispatch("k", send("three"))).toMatchObject({ reason: "busy" });
  expect(await h.manager.dispatch("k", { op: "withdraw", clientId: "two" })).toMatchObject({
    delivery: "withdrawn",
  });
  await h.manager.dispatch("k", send("three"), { tabId: "tab" });
  expect(turns).toEqual(["one-"]);
  await h.clock.advance(5);
  expect(turns).toEqual(["one-", "three-tab"]);
  expect(h.seen.filter((b) => b.type === "turn_started").map((b) => b.clientIds)).toEqual([
    ["one"],
    ["three"],
  ]);
});
it("refuses unsupported turn input", async () => {
  const h = await setup([{}], { turnFor: () => ({ systemPromptAppend: "extra" }) });
  expect(await h.start()).toMatchObject({ reason: "unsupported" });
});
it("settles the failed turn before resuming under the restart budget", async () => {
  const h = await setup([
    { turns: [{ steps: [{ crash: "lost" }] }] },
    { exit: { reason: "spawn_failed" } },
    {},
  ]);
  await h.start();
  expect(h.seen.map((b) => b.type).slice(-3)).toEqual([
    "turn_ended",
    "session_exited",
    "session_exited",
  ]);
  expect(h.backend.starts).toHaveLength(2);
  await h.clock.advance(9);
  expect(h.backend.starts).toHaveLength(2);
  await h.clock.advance(1);
  expect(h.manager.phase("k")).toBe("idle");
  expect(h.backend.starts[2]?.resume).toBe(h.backend.starts[0]?.handle);
});
/** A chat whose engine crashed in its first turn, held while the end is still being written. */
async function crashing(o: Parameters<typeof setup>[1] = {}, queued: string[] = []) {
  const written = Promise.withResolvers<void>();
  const h: Awaited<ReturnType<typeof setup>> = await setup(
    [{ turns: [{ steps: [{ wait: 5 }, { crash: "lost" }] }] }, {}],
    {
      ...o,
      sinkFor(key) {
        const sink = createSink<AgentEventBody>(h.log, key, { route: agentLogRoute() });
        return {
          ...sink,
          async write(bodies) {
            if (bodies.some((b) => b.type === "session_exited")) await written.promise;
            return sink.write(bodies);
          },
        };
      },
    },
  );
  await h.start();
  for (const id of queued) await h.manager.dispatch("k", send(id));
  await h.clock.advance(5);
  return { h, written };
}
const prompts = (seen: readonly AgentEventBody[]) =>
  seen.flatMap((b) => (b.type === "turn_started" ? [...b.clientIds] : []));
it("keeps a waiting message for the next process when a command arrives during a crash", async () => {
  const { h, written } = await crashing({}, ["two"]);
  const change = h.manager.dispatch("k", { op: "configure", settings: { model: "m" } });
  await h.clock.advance(0);
  written.resolve();
  expect(await change).toMatchObject({ status: "refused" });
  await h.clock.advance(20);
  expect(prompts(h.seen)).toEqual(["one", "two"]);
  expect(h.manager.phase("k")).toBe("idle");
});
it("is not left working by a message whose process ended while its turn was prepared", async () => {
  const prepared = Promise.withResolvers<void>();
  const { h, written } = await crashing({
    async turnFor(_key, c) {
      if (c.clientId === "two") await prepared.promise;
      return {};
    },
  });
  const lost = h.manager.dispatch("k", send("two"));
  await h.clock.advance(0);
  written.resolve();
  await h.clock.advance(20);
  prepared.resolve();
  expect(await lost).toMatchObject({ reason: "not_running" });
  expect(h.manager.phase("k")).toBe("idle");
  expect(await h.start("three")).toMatchObject({ status: "ok" });
  expect(prompts(h.seen)).toEqual(["one", "three"]);
});
it.each(["auth_required", "engine_mismatch", "spec_rejected"] as const)(
  "never retries %s",
  async (reason) => {
    const h = await setup([{ turns: [{ steps: [{ crash: "lost" }] }] }, { exit: { reason } }]);
    await h.start();
    await h.clock.advance(100);
    expect(h.backend.starts).toHaveLength(2);
    expect(h.manager.phase("k")).toBe("failed");
  },
);
it("stops after the scope is dropped", async () => {
  const h = await setup([{ turns: [{ steps: [{ wait: 10 }, { text: "late" }] }] }]);
  await h.start();
  await h.log.dropScope("k");
  await h.clock.advance(10);
  expect(h.manager.phase("k")).toBe("failed");
  expect(h.clock.pending()).toBe(0);
});
it("waits for the flushed write even across overlapping drains", async () => {
  const gate = Promise.withResolvers<void>();
  const output: AgentEventBody[] = [];
  const c = createDeltaCoalescer({
    clock: fakeClock(),
    maxBytes: 4,
    windowMs: 100,
    async flush(batch) {
      await gate.promise;
      output.push(...batch);
    },
  });
  const delta = { type: "item_delta", itemId: "text", channel: "text", text: "é" } as const;
  c.push(delta);
  c.push(delta);
  let landed = false;
  const done = c.drain().then(() => {
    landed = true;
  });
  await Promise.resolve();
  expect(landed).toBe(false);
  gate.resolve();
  await done;
  expect(output).toEqual([{ ...delta, text: "éé" }]);
});

it("flushes a buffered delta before another sink writes, then expires open work on a crash", async () => {
  let emit: ((b: AgentEventBody) => void) | undefined;
  const h = await setup([], {
    backend: {
      id: "stream",
      capabilities: () => SCRIPTED_CAPABILITIES,
      start(_spec, deps) {
        emit = (b) => deps.emit(b);
        emit({ type: "session_ready", handle: "running", settings: {} });
        return {
          dispatch: () => ({ status: "ok" }),
          async stop() {
            deps.emit({ type: "session_exited", reason: "stopped", resumable: true });
          },
        };
      },
    },
  });
  await h.start();
  if (!emit) throw new Error("Missing backend");
  emit({ type: "turn_started", turnId: "turn", clientIds: ["one"] });
  emit({ type: "item_open", kind: "text", itemId: "message" });
  emit({ type: "item_delta", itemId: "message", channel: "text", text: "part" });
  await createSink<AgentEventBody>(h.log, "k").write([{ type: "settings", settings: {} }]);
  const page = await h.log.read("k", 0, { limit: 30, maxBytes: 100000 });
  expect(page.entries.slice(-2).map((e) => e.body.type)).toEqual(["item_delta", "settings"]);
  emit({
    type: "request_open",
    request: { kind: "permission", requestKey: "pending", offered: ["deny"] },
  });
  await h.clock.advance(0);
  emit({ type: "session_exited", reason: "crashed", resumable: true });
  await h.clock.advance(0);
  expect(h.seen.slice(-5)).toEqual([
    { type: "request_closed", requestKey: "pending", how: "expired", by: "backend" },
    { type: "item_final", itemId: "message", text: "part" },
    { type: "turn_ended", turnId: "turn", outcome: "failed", reason: "lost" },
    { type: "session_exited", reason: "crashed", resumable: true },
    { type: "session_ready", handle: "running", settings: {} },
  ]);
  await h.manager.stop("k");
  expect(h.clock.pending()).toBe(0);
});

it("leaves native delivery to the backend without applying the local queue limit", async () => {
  const backend = createScriptedBackend({
    scripts: [{ turns: [{ steps: [{ wait: 5 }] }] }],
    capabilities: SCRIPTED_CAPABILITIES,
  });
  const h = await setup([], { backend, maxQueued: 0 });
  await h.start();
  expect(await h.manager.dispatch("k", send("native"))).toMatchObject({ delivery: "queued" });
  await h.clock.advance(5);
  expect(h.seen.filter((b) => b.type === "turn_started").map((b) => b.clientIds)).toEqual([
    ["one"],
    ["native"],
  ]);
  expect(h.manager.phase("k")).toBe("idle");
});

it("counts the first restart in the attempt budget", async () => {
  const h = await setup([
    { turns: [{ steps: [{ crash: "lost" }] }] },
    { exit: { reason: "spawn_failed" } },
  ]);
  await h.start();
  await h.clock.advance(500);
  expect(h.backend.starts).toHaveLength(3);
  expect(h.manager.phase("k")).toBe("failed");
  expect(h.clock.pending()).toBe(0);
});
it("times out a silent start and stops its session", async () => {
  let stopped = false;
  const h = await setup([], {
    backend: {
      id: "quiet",
      capabilities: () => SCRIPTED_CAPABILITIES,
      start(_spec, deps) {
        return {
          dispatch: () => ({ status: "refused", reason: "not_ready" }),
          async stop() {
            stopped = true;
            deps.emit({ type: "session_exited", reason: "stopped", resumable: false });
          },
        };
      },
    },
  });
  const result = h.manager.dispatch("k", send("one"));
  await h.clock.advance(0);
  await h.clock.advance(50);
  expect(await result).toEqual({ status: "refused", reason: "timeout" });
  expect(stopped).toBe(true);
  expect(h.manager.phase("k")).toBe("failed");
});

it("refuses a retry while awaiting input without duplicating its prompt or taking a queue slot", async () => {
  const phases: string[] = [];
  const h = await setup([{ turns: [{ steps: [permission] }] }], {
    onPhase: (_key, phase) => phases.push(phase),
  });
  await h.start();
  expect(h.manager.phase("k")).toBe("needs_input");
  phases.length = 0;
  expect(await h.manager.dispatch("k", send("one"))).toMatchObject({
    status: "refused",
    reason: "rejected",
  });
  expect(await h.manager.dispatch("k", send("two"))).toMatchObject({ delivery: "queued" });
  await h.manager.dispatch("k", {
    op: "respond",
    requestKey: h.requestKey(),
    decision: { kind: "cancel" },
  });
  await h.clock.advance(0);
  expect(phases).toEqual(["working", "idle"]);
  expect(
    h.seen.flatMap((b) => (b.type === "item_open" && b.kind === "prompt" ? [b.clientId] : [])),
  ).toEqual(["one", "two"]);
});

it("does not invent a failed prompt when the resumed backend recognises a queued retry", async () => {
  const h = await setup([{}, { turns: [{ steps: [permission] }] }]);
  await h.start();
  await h.manager.stop("k");
  await h.start("two");
  await h.manager.dispatch("k", send("one"));
  await h.manager.dispatch("k", {
    op: "respond",
    requestKey: h.requestKey(),
    decision: { kind: "cancel" },
  });
  await h.clock.advance(0);
  expect(
    h.seen.flatMap((b) => (b.type === "item_open" && b.kind === "prompt" ? [b.clientId] : [])),
  ).toEqual(["one", "two"]);
  expect(h.manager.phase("k")).toBe("idle");
});

it("keeps an answered prompt that the backend lists only after its turn has started", async () => {
  const inner = createScriptedBackend({
    scripts: [{ turns: [{ steps: [{ text: "Hi" }] }] }],
    capabilities: SCRIPTED_CAPABILITIES,
  });
  const h = await setup([], {
    backend: {
      ...inner,
      start(spec, deps) {
        const held: AgentEventBody[] = [];
        return inner.start(spec, {
          ...deps,
          emit(b) {
            if (b.type === "item_open" && b.kind === "prompt") held.push(b);
            else deps.emit(b);
            if (b.type === "turn_started") for (const prompt of held.splice(0)) deps.emit(prompt);
          },
        });
      },
    },
  });
  await h.start();
  await h.clock.advance(0);
  expect(h.manager.phase("k")).toBe("idle");
  await h.clock.advance(100);
  expect(h.manager.phase("k")).toBe("dormant");
  expect(h.seen.map((b) => b.type)).toContain("session_exited");
  expect(h.seen.filter((b) => b.type === "item_final" && b.delivery === "failed")).toEqual([]);
});
