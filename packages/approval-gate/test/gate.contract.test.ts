import { fakeClock } from "@keel-kit/base/testing/clock";
import { sequentialIds } from "@keel-kit/base/testing/ids";
import { vitestApi } from "@keel-kit/contract-kit/vitest";
import { composeVersionOf, createEventLog, createSink, type TypedBody } from "@keel-kit/event-log";
import { memoryLogStore } from "@keel-kit/event-log/testing/log-store";
import { invariant } from "@keel-kit/result";
import { expect, it } from "vitest";
import { z } from "zod";
import {
  approvalMatches,
  createGate,
  defineKind,
  type GateOptions,
  hashPayload,
  type ProposalEventBody,
  proposalEventTypes,
} from "../src/index.ts";
import { memoryProposalStore } from "../src/testing/proposal-store.ts";
import { describeProposalStoreConformance } from "../src/testing.ts";

describeProposalStoreConformance(memoryProposalStore, vitestApi);
async function setup(kinds: GateOptions["kinds"], cleanup: (f: () => Promise<void>) => void) {
  const clock = fakeClock();
  const db = memoryLogStore<TypedBody>({ clock, versionOf: composeVersionOf(proposalEventTypes) });
  const log = createEventLog({
    clock,
    reader: db,
    writer: db,
    maxQueued: 10,
    readPage: { limit: 20, maxBytes: 100000 },
  });
  await log.start();
  cleanup(() => log.stop());
  const store = memoryProposalStore();
  const answers: unknown[] = [];
  const gate = createGate({
    store,
    kinds,
    clock,
    ids: sequentialIds(),
    maxOpenPerKey: 1,
    canDecide: (a) => a === "person",
    sinkFor: (key) => createSink<ProposalEventBody>(log, key),
    async respond(key, id, d) {
      answers.push({ key, id, d });
      return { status: "ok" };
    },
  });
  return { gate, store, answers, clock };
}
const input = { key: "k", kind: "write", payload: "first", summary: null };
it("binds edited data once, including provenance and uncertain recovery", async ({
  onTestFinished,
}) => {
  let calls = 0;
  const { gate } = await setup(
    {
      write: defineKind({
        mode: "deferred",
        schema: z.string(),
        editable: true,
        async apply(p, a, c) {
          calls++;
          expect(p).toBe("second");
          const binding = { id: a.proposalId, hash: await hashPayload("write", p) };
          expect(approvalMatches(a, binding)).toBe(true);
          expect(approvalMatches({ ...a }, binding)).toBe(false);
          await c.progress(1);
          return { status: "uncertain" };
        },
      }),
    },
    onTestFinished,
  );
  const r = await gate.propose(input);
  invariant(r.ok, "open");
  const { id, hash } = r.value;
  expect(await gate.approve(id, "old", "person")).toMatchObject({ error: { kind: "stale_hash" } });
  const a = await gate.approve(id, hash, "person", { edited: "second" });
  invariant(a.ok && a.value.run, "run");
  expect((await Promise.all([a.value.run(), a.value.run()]))[0]).toMatchObject({
    status: "uncertain",
    progress: 1,
  });
  expect(calls).toBe(1);
  expect(await gate.reject(id, "person")).toMatchObject({ error: { kind: "needs_person" } });
  expect(await gate.resolve(id, "person", "landed")).toMatchObject({ value: { status: "done" } });
});
it("prevents double consumption and stale writes", async ({ onTestFinished }) => {
  const { gate, store } = await setup(
    { write: defineKind({ mode: "deferred", schema: z.string() }) },
    onTestFinished,
  );
  const r = await gate.propose(input);
  invariant(r.ok, "open");
  const { id, hash } = r.value;
  await gate.approve(id, hash, "person");
  const consume = () => gate.consume("k", "write", "first");
  expect((await Promise.all([consume(), consume()])).filter((item) => item.ok)).toHaveLength(1);
  expect(await gate.recover()).toMatchObject([{ status: "uncertain" }]);
  const other = await gate.propose(input);
  invariant(other.ok, "open");
  const row = await store.get(other.value.id);
  invariant(row, "record");
  await store.replace({ ...row, payload: "different", version: 2 }, 1);
  expect(await gate.approve(row.id, row.hash, "person")).toMatchObject({
    error: { kind: "tampered" },
  });
});
it("owns permission requests until settlement", async ({ onTestFinished }) => {
  const { gate, answers, store } = await setup(
    { write: defineKind({ mode: "in_turn", schema: z.string(), editable: true }) },
    onTestFinished,
  );
  const ask = gate.policy({ edit: "write" }, () => ({ verdict: "deny", message: "no" }));
  for (const requestKey of ["r", "s"]) {
    expect(
      await ask(
        {
          kind: "permission",
          requestKey,
          tool: { name: "edit", family: "shell", input: "first" },
          offered: ["allow_once", "deny"],
        },
        { key: "k", cwd: ".", settings: {} },
      ),
    ).toEqual({ verdict: "ask" });
    expect(gate.ownsRequest("k", requestKey)).toBe(true);
    const r = await store.byRequestKey("k", requestKey);
    invariant(r, "proposal");
    if (requestKey === "s")
      await gate.observe("k", [{ type: "request_closed", requestKey, how: "expired" }]);
    expect((await gate.approve(r.id, r.hash, "person", { edited: "second" })).ok).toBe(
      requestKey === "r",
    );
    expect(gate.ownsRequest("k", requestKey)).toBe(false);
  }
  expect(answers).toMatchObject([{ d: { kind: "allow", updatedInput: "second" } }]);
});

import { agentEventTypes } from "@keel-kit/agent-contract";
import {
  createScriptedBackend,
  SCRIPTED_CAPABILITIES,
} from "@keel-kit/agent-contract/testing/backend";
import { createSessionManager, denyAll, type SessionManager } from "@keel-kit/agent-sessions";
import { agentLogRoute } from "@keel-kit/agent-sessions/log-route";
import { memorySessionStore } from "@keel-kit/agent-sessions/testing/session-store";
import { seededRandom } from "@keel-kit/base/testing/random";

it("protects the owner path through a session manager", async ({ onTestFinished }) => {
  const clock = fakeClock();
  const db = memoryLogStore<TypedBody>({
    clock,
    versionOf: composeVersionOf(proposalEventTypes, agentEventTypes),
  });
  const log = createEventLog({
    clock,
    reader: db,
    writer: db,
    maxQueued: 10,
    readPage: { limit: 50, maxBytes: 100000 },
  });
  await log.start();
  const store = memoryProposalStore();
  let manager: SessionManager;
  const gate = createGate({
    store,
    kinds: { edit: defineKind({ mode: "in_turn", schema: z.string() }) },
    clock,
    ids: sequentialIds(),
    maxOpenPerKey: 1,
    canDecide: () => true,
    sinkFor: (key) => createSink<ProposalEventBody>(log, key),
    respond: (...args) => manager.ownerRespond(...args),
  });
  const backend = createScriptedBackend({
    scripts: [
      {
        turns: [{ steps: [{ tool: { name: "edit", family: "read", input: "first" }, ask: true }] }],
      },
    ],
    capabilities: SCRIPTED_CAPABILITIES,
  });
  const opened = Promise.withResolvers<void>();
  manager = createSessionManager({
    backend,
    clock,
    ids: sequentialIds(),
    random: seededRandom(2),
    store: memorySessionStore(),
    policy: gate.policy({ edit: "edit" }, denyAll),
    ownsRequest: (...args) => gate.ownsRequest(...args),
    taps: [
      async (key, bodies) => {
        await gate.observe(key, bodies);
        if (bodies.some((b) => b.type === "request_open")) opened.resolve();
      },
    ],
    sinkFor: (key) => createSink(log, key, { route: agentLogRoute() }),
    specFor: () => ({
      cwd: "workspace",
      tools: "inherit",
      settingSources: "inherit",
      plugins: "inherit",
      mcp: "inherit",
      writeFence: "none",
      env: "inherit",
    }),
    requestTimeoutMs: { permission: 500 },
    idleStopMs: 1000,
    readyTimeoutMs: 50,
    restart: { baseMs: 10, maxMs: 100, jitter: "none", maxAttempts: 2 },
    maxQueued: 1,
  });
  onTestFinished(async () => {
    await manager.shutdown(0);
    await log.stop();
  });
  const sent = manager.dispatch("k", {
    op: "send",
    clientId: "client",
    content: [{ type: "text", text: "Write" }],
  });
  await clock.advance(0);
  await sent;
  await opened.promise;
  await clock.advance(0);
  const [p] = await store.list({});
  invariant(p?.requestKey, "request");
  expect(
    await manager.dispatch("k", {
      op: "respond",
      requestKey: p.requestKey,
      decision: { kind: "allow", scope: "once" },
    }),
  ).toMatchObject({ reason: "rejected" });
  expect((await store.get(p.id))?.status).toBe("open");
  expect(await gate.approve(p.id, p.hash, "person")).toMatchObject({
    value: { proposal: { status: "done" } },
  });
});
it("links supersession and refuses expired, forbidden and unsupported edits", async ({
  onTestFinished,
}) => {
  const { gate, store, clock } = await setup(
    { write: defineKind({ mode: "deferred", schema: z.string(), ttlMs: 100 }) },
    onTestFinished,
  );
  const first = await gate.propose(input);
  invariant(first.ok, "first");
  expect(await gate.propose(input)).toMatchObject({ error: { kind: "too_many_open" } });
  const replacement = await gate.propose({ ...input, supersedes: first.value.id });
  invariant(replacement.ok, "second");
  const { id, hash } = replacement.value;
  expect(await store.get(first.value.id)).toMatchObject({ status: "superseded", supersededBy: id });
  expect(await gate.approve(id, hash, "other")).toMatchObject({ error: { kind: "forbidden" } });
  expect(await gate.approve(id, hash, "person", { edited: "edit" })).toMatchObject({
    error: { kind: "not_editable" },
  });
  await clock.advance(100);
  expect(await gate.sweep()).toBe(1);
  expect(await gate.approve(id, hash, "person")).toMatchObject({ error: { kind: "expired" } });
});
it("passes harmless input, refuses dangerous input, and denies a reviewed request", async ({
  onTestFinished,
}) => {
  const { gate, store, answers } = await setup(
    {
      write: defineKind({
        mode: "in_turn",
        schema: z.string(),
        async precheck(p) {
          return p === "ok" ? "allow" : p === "bad" ? "refuse" : "needs_approval";
        },
      }),
    },
    onTestFinished,
  );
  const policy = gate.policy({ edit: "write" }, denyAll);
  const request = (text: string) =>
    policy(
      {
        kind: "permission",
        requestKey: text,
        offered: ["allow_once", "deny"],
        tool: { family: "shell", name: "edit", input: text },
      },
      { key: "k", cwd: ".", settings: {} },
    );
  expect(await request("ok")).toMatchObject({ verdict: "allow" });
  expect(await request("bad")).toMatchObject({ verdict: "deny" });
  expect(await store.list({})).toEqual([]);
  expect(await request("ask")).toMatchObject({ verdict: "ask" });
  const r = await store.byRequestKey("k", "ask");
  invariant(r, "request");
  expect((await gate.reject(r.id, "person")).ok).toBe(true);
  expect(answers).toMatchObject([{ d: { kind: "deny" } }]);
});
