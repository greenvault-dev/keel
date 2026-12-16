import { agentEventTypes } from "@keel-kit/agent-contract";
import { fakeClock } from "@keel-kit/base/testing/clock";
import { sequentialIds } from "@keel-kit/base/testing/ids";
import { vitestApi } from "@keel-kit/contract-kit/vitest";
import { describeCatalogConformance } from "@keel-kit/copy/testing";
import { composeVersionOf, createEventLog, createSink } from "@keel-kit/event-log";
import { memoryLogStore } from "@keel-kit/event-log/testing/log-store";
import { ok } from "@keel-kit/result";
import { anchorRef } from "@keel-kit/ui-contracts";
import { recordingHighlighter } from "@keel-kit/ui-contracts/testing/highlighter";
import { expect, it } from "vitest";
import { z } from "zod";
import {
  agentViewCopy,
  createClaimer,
  createViewRegistry,
  defineAction,
  type UiEventBody,
  uiEventTypes,
} from "../src/index.ts";
import { createUiRequestBroker } from "../src/server.ts";
import { memoryClaimTransport } from "../src/testing/claim-transport.ts";
import { describeClaimTransportConformance } from "../src/testing.ts";

const pending = async (): Promise<UiEventBody[]> => [
  {
    type: "ui.request",
    id: "a",
    tabId: "origin",
    tool: "highlight",
    input: { view: "page", element: "title" },
  },
  {
    type: "ui.request",
    id: "b",
    tabId: "origin",
    tool: "run_view_action",
    input: { view: "page", action: "leave", input: 1 },
  },
];
describeClaimTransportConformance(memoryClaimTransport, vitestApi);
it("reclaims on reload, serializes actions and answers before leaving", async () => {
  const clock = fakeClock(),
    registry = createViewRegistry(),
    highlighter = recordingHighlighter({ clock }),
    calls: string[] = [];
  const transport = memoryClaimTransport({ a: "origin", b: "origin" });
  registry.register({
    id: "page",
    state: () => null,
    elements: { title: anchorRef("title") },
    actions: [
      defineAction({
        name: "leave",
        input: z.number(),
        outward: true,
        description: "Leave",
        run(n) {
          calls.push(String(n));
          expect(transport.answers.has("b")).toBe(true);
          return null;
        },
      }),
    ],
  });
  expect((await registry.run("page", "leave", "bad")).ok).toBe(false);
  await transport.claim("a", "origin");
  const c = createClaimer({
    registry,
    highlighter,
    transport,
    route: () => "/page",
    navigate: () => {},
    subscribe: () => () => {},
    pending,
    tabId: "origin",
  });
  await clock.advance(0);
  expect(highlighter.calls.map((x) => x.op)).toEqual(["scrollTo", "highlight"]);
  expect([...transport.answers.keys()]).toEqual(["a", "b"]);
  expect(calls).toEqual(["1"]);
  c.dispose();
});
it("logs claim and terminal events with origin enforcement, timeout and interrupt", async () => {
  const clock = fakeClock(),
    limits = { limit: 100, maxBytes: 100000 };
  const store = memoryLogStore<UiEventBody>({
    clock,
    versionOf: composeVersionOf(agentEventTypes, uiEventTypes),
  });
  const log = createEventLog({
    reader: store,
    writer: store,
    clock,
    maxQueued: 50,
    readPage: limits,
  });
  const b = createUiRequestBroker({
    clock,
    ids: sequentialIds(),
    timeoutMs: 100,
    sinkFor: (key) => createSink(log, key),
  });
  const ac = new AbortController();
  const run = () =>
    b.tools()[0]?.run({}, { context: { key: "room", tabId: "origin" }, signal: ac.signal });
  const first = run();
  expect(b.claim("id-1", "other").ok).toBe(false);
  expect(b.claim("id-1", "origin").ok).toBe(true);
  expect(b.answer("id-1", "other", ok(null)).ok).toBe(false);
  expect(b.answer("id-1", "origin", ok(null)).ok).toBe(true);
  expect(await first).toEqual({ content: null });
  const late = run();
  await clock.advance(101);
  expect((await late)?.isError).toBe(true);
  const aborted = run();
  ac.abort();
  expect((await aborted)?.isError).toBe(true);
  await clock.advance(0);
  expect(b.pending("room")).toEqual([]);
  expect((await store.read("room", 0, limits)).entries.map((r) => r.body.type)).toEqual([
    "ui.request",
    "ui.claimed",
    "ui.answered",
    "ui.request",
    "ui.expired",
    "ui.request",
    "ui.expired",
  ]);
});

describeCatalogConformance(() => ({ namespaces: [agentViewCopy] }), vitestApi);
const request = (id: string, input: number, tabId = "origin") => ({
  type: "ui.request" as const,
  id,
  tool: "run_view_action",
  tabId,
  input: { view: "counter", action: "set", input },
});
it("queues live rows behind the pending replay and ignores the other tab", async () => {
  const clock = fakeClock(),
    registry = createViewRegistry(),
    transport = memoryClaimTransport({ first: "origin", second: "origin" });
  const gate = Promise.withResolvers<number>();
  const calls: number[] = [];
  registry.register({
    id: "counter",
    state: () => 0,
    actions: [
      defineAction({
        name: "set",
        input: z.number(),
        description: "Set",
        run(v) {
          calls.push(v);
          return v === 1 ? gate.promise : v;
        },
      }),
    ],
  });
  const c = createClaimer({
    registry,
    transport,
    route: () => "/",
    navigate: () => {},
    highlighter: recordingHighlighter({ clock }),
    pending: async () => [request("first", 1)],
    tabId: "origin",
    subscribe(cb) {
      cb({ seq: 1, v: 1, at: 0, body: request("first", 1) });
      cb({ seq: 2, v: 1, at: 0, body: request("second", 3, "other") });
      cb({ seq: 3, v: 1, at: 0, body: request("second", 2) });
      return () => {};
    },
  });
  await clock.advance(0);
  expect(calls).toEqual([1]);
  gate.resolve(1);
  await clock.advance(0);
  expect(calls).toEqual([1, 2]);
  c.dispose();
});
