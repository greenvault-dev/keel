// What becomes of a message that waits, and of an answer that is cut off, when a person or the app stops.
import type { AgentEventBody, Settled } from "@keel-kit/agent-contract";
import {
  createScriptedBackend,
  SCRIPTED_CAPABILITIES,
} from "@keel-kit/agent-contract/testing/backend";
import {
  applyEvents,
  emptyTranscript,
  endingOf,
  type Transcript,
} from "@keel-kit/agent-contract/transcript";
import { createSink } from "@keel-kit/event-log";
import { expect, it } from "vitest";
import { endUnfinished } from "../src/index.ts";
import { agentLogRoute } from "../src/log-route.ts";
import { type Harness, permission, send, setup, tool } from "./setup.ts";

async function chat({ log }: Harness): Promise<Transcript> {
  const page = await log.read("k", 0, { limit: 100, maxBytes: 100_000 });
  return applyEvents(emptyTranscript(), page.entries);
}
const promptIn = (t: Transcript, clientId: string) => t.items.get(t.byClientId.get(clientId) ?? "");
const answered = ({ seen }: Harness) =>
  seen.flatMap((b) => (b.type === "turn_started" ? [...b.clientIds] : []));
const stop = ({ manager }: Harness) => manager.dispatch("k", { op: "interrupt" });
const slow = { turns: [{ steps: [{ wait: 5 }, { text: "Hi" }] }] };

it("gives a waiting message back on a stop and takes it again when the person sends it again", async () => {
  const h = await setup([slow]);
  await h.start();
  const meta = { author: "a" };
  await h.manager.dispatch("k", { ...send("two"), meta });
  const stopped = stop(h);
  await h.clock.advance(10);
  expect(await stopped).toEqual({ status: "ok" });
  const t = await chat(h);
  expect(promptIn(t, "two")).toMatchObject({ delivery: "withdrawn", meta });
  const types = h.seen.map((b) => (b.type === "item_final" ? b.delivery : b.type));
  expect(types.indexOf("withdrawn")).toBeLessThan(types.indexOf("turn_ended"));
  expect(endingOf(t)).toBe("stopped");
  expect(answered(h)).toEqual(["one"]);

  expect(await h.start("two")).toMatchObject({ status: "ok" });
  await h.clock.advance(10);
  expect(answered(h)).toEqual(["one", "two"]);
  expect(promptIn(await chat(h), "two")).toMatchObject({ delivery: "started" });
  expect(await h.manager.dispatch("k", send("two"))).toMatchObject({ reason: "rejected" });
});

it("takes back a message whose turn was being prepared when the person stopped", async () => {
  const prepared = Promise.withResolvers<void>();
  const h = await setup([slow], {
    async turnFor(_key, { clientId }) {
      if (clientId === "one") await prepared.promise;
      return {};
    },
  });
  const first = h.start();
  await h.clock.advance(0);
  const next = h.manager.dispatch("k", send("two"));
  expect(await stop(h)).toEqual({ status: "ok" });
  prepared.resolve();
  const withdrawn: Settled = { status: "ok", delivery: "withdrawn" };
  expect(await Promise.all([first, next])).toEqual([withdrawn, withdrawn]);
  expect(h.manager.phase("k")).toBe("idle");
  await h.start("three");
  await h.clock.advance(5);
  expect(answered(h)).toEqual(["three"]);
});

it("takes back what waits for an engine that is being started again", async () => {
  const h = await setup([
    { turns: [{ steps: [{ wait: 5 }, { crash: "lost" }] }] },
    { exit: { reason: "spawn_failed" } },
    {},
  ]);
  await h.start();
  await h.manager.dispatch("k", send("two"));
  await h.clock.advance(5);
  expect(h.manager.phase("k")).toBe("backing_off");
  expect(await stop(h)).toEqual({ status: "ok" });
  await h.clock.advance(20);
  expect(h.manager.phase("k")).toBe("idle");
  expect(answered(h)).toEqual(["one"]);
});

it.each([
  ["a planned shutdown", (h: Harness) => h.manager.shutdown(10), "interrupted"],
  ["a stop of the session", (h: Harness) => h.manager.stop("k"), "stopped"],
  [
    "a shutdown after the person had stopped",
    async (h: Harness) => {
      void stop(h);
      await h.manager.shutdown(10);
    },
    "stopped",
  ],
] as const)("ends an answer under %s as %s", async (_, end, ending) => {
  const h = await setup([slow]);
  await h.start();
  await h.manager.dispatch("k", send("two"));
  const done = end(h);
  await h.clock.advance(10);
  await done;
  const t = await chat(h);
  expect(endingOf(t)).toBe(ending);
  expect(promptIn(t, "two")?.delivery).toBe("withdrawn");
  expect(answered(h)).toEqual(["one"]);
});

it("says that a call which was running is lost", async () => {
  const h = await setup([]);
  const sinkFor = (key: string) =>
    createSink<AgentEventBody>(h.log, key, { route: agentLogRoute() });
  await sinkFor("k").write([
    { type: "session_ready", handle: "h", settings: {} },
    { type: "turn_started", turnId: "t", clientIds: [] },
    { type: "item_open", itemId: "a", kind: "tool", turnId: "t", tool },
    { type: "tool_update", itemId: "a", status: "running" },
  ]);
  await endUnfinished({ log: h.log, keys: ["k"], sinkFor });
  expect((await chat(h)).items.get("a")).toMatchObject({ status: "cancelled", lost: true });
});

it("ends the chats that a dead process left open, once", async () => {
  const backend = createScriptedBackend({
    scripts: [{ turns: [{ steps: [permission] }] }],
    capabilities: SCRIPTED_CAPABILITIES,
  });
  const h = await setup([], { backend });
  await h.start();
  await h.manager.dispatch("k", send("two"));
  expect((await chat(h)).phase).toBe("needs_input");

  const sinkFor = (key: string) =>
    createSink<AgentEventBody>(h.log, key, { route: agentLogRoute() });
  const boot = () => endUnfinished({ log: h.log, keys: ["k", "unknown"], sinkFor });
  await boot();
  const t = await chat(h);
  expect(t.phase).toBe("dormant");
  expect(endingOf(t)).toBe("interrupted");
  expect([...t.requests.values()].map((r) => r.state)).toEqual(["expired"]);
  expect([...t.items.values()].flatMap((i) => i.status ?? [])).toEqual(["cancelled"]);
  expect(promptIn(t, "two")?.delivery).toBe("withdrawn");
  await boot();
  expect((await chat(h)).head).toBe(t.head);
});
