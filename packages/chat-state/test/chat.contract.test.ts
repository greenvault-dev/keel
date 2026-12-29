import { type AgentRequest, checkDecision } from "@keel-kit/agent-contract";
import type { Json } from "@keel-kit/base";
import { fakeClock } from "@keel-kit/base/testing/clock";
import { vitestApi } from "@keel-kit/contract-kit/vitest";
import { describeCatalogConformance } from "@keel-kit/copy/testing";
import { memoryLogFeed } from "@keel-kit/event-log/testing/log-feed";
import { err, ok } from "@keel-kit/result";
import { expect, it } from "vitest";
import {
  type ChatTransport,
  chatCopy,
  chatModes,
  createChatStore,
  createDraftStore,
  DraftSchema,
  formFields,
  httpTransport,
  permissionChoices,
  quoteMessage,
  type RowOptions,
  submitDecision,
  TransportFailures,
  type TransportResult,
} from "../src/index.ts";
import { memoryChatTransport } from "../src/testing/chat-transport.ts";
import { memoryDraftStore } from "../src/testing/draft-store.ts";
import { memoryThreadSource } from "../src/testing/thread-source.ts";
import {
  describeChatTransportConformance,
  describeDraftStoreConformance,
  describeThreadSourceConformance,
} from "../src/testing.ts";

it("quotes each line without replacing an unsent reply", () => {
  const draft = { text: "My reply", attachments: [] };
  expect(quoteMessage(draft, "First\nSecond\n")).toEqual({
    ...draft,
    text: "> First\n> Second\n\nMy reply",
  });
  expect(quoteMessage(draft, " ")).toBe(draft);
});

describeCatalogConformance(() => ({ namespaces: [chatCopy] }), vitestApi);
describeChatTransportConformance(memoryChatTransport, vitestApi);
describeChatTransportConformance(
  () => httpTransport({ url: "/", fetch: async () => Response.json({ status: "ok" }) }),
  vitestApi,
);
describeDraftStoreConformance(memoryDraftStore, vitestApi);
it("keeps local edits across a failed durable save without sharing a mutable draft", () => {
  const store = createDraftStore({
    load: () => DraftSchema.parse({ text: "original" }),
    save() {},
  });
  expect(store.load("thread")).toEqual({ text: "original" });
  const next = { text: "new" };
  store.save("thread", next);
  next.text = "other";
  expect(store.load("thread")).toEqual({ text: "new" });
  expect(store.load("other")).toEqual({ text: "original" });
});
describeThreadSourceConformance(() => {
  const source = memoryThreadSource();
  return { source, change: () => source.set([]) };
}, vitestApi);
function setup(transport?: ChatTransport, rows: RowOptions = {}) {
  const feed = memoryLogFeed<Json>();
  let id = 0,
    seq = 0;
  const store = createChatStore({
    key: "x",
    rows,
    feed,
    clock: fakeClock(),
    ids: { next: () => String(++id) },
    meta: () => ({ author: "me" }),
    ...(transport ? { transport } : {}),
  });
  return {
    store,
    push: (...b: Json[]) => feed.push(b.map((body) => ({ seq: (seq += 2), at: 0, v: 1, body }))),
    feed,
  };
}
it("keeps the optimistic identity through failure, retry and delivery", async () => {
  const { store, push } = setup(
    memoryChatTransport([
      err(TransportFailures.make("offline", "offline")),
      ok({ status: "ok" }),
      err(TransportFailures.make("unauthorized", "expired")),
    ]),
  );
  expect(store.getState().localSendCount).toBe(0);
  store.setDraft({ text: "Hi" });
  await store.send();
  expect(store.getState().rows[0]).toMatchObject({ key: "1", delivery: "send_failed" });
  expect(store.getState().localSendCount).toBe(1);
  await store.retry("1");
  push({
    type: "item_open",
    kind: "prompt",
    clientId: "1",
    itemId: "p",
    content: [{ type: "text", text: "Hi" }],
  });
  expect(store.getState().rows.map((r) => r.key)).toEqual(["1"]);
  expect(store.getState().localSendCount).toBe(1);
  await store.send([{ type: "text", text: "next" }]);
  expect(store.getState().localSendCount).toBe(2);
  expect(store.getState().auth).toBe("expired");
  await store.withdraw("2");
  expect(store.getState().rows).toHaveLength(1);
  expect((await setup().store.interrupt()).ok).toBe(false);
});
it("trusts the log over a send whose result was lost", async () => {
  const landed = { type: "item_open", kind: "prompt", itemId: "p", content: [] };
  const lost = err(TransportFailures.make("offline", "offline"));
  for (const first of ["log", "result"]) {
    const { store, push } = setup(memoryChatTransport([lost]));
    const sent = store.send([{ type: "text", text: "Hi" }]);
    if (first === "result") await sent;
    push({ type: "turn_started", turnId: "t", clientIds: ["1"] }, { ...landed, clientId: "1" });
    await sent;
    expect(store.getState().rows).toMatchObject([{ key: "1", delivery: "started" }]);
  }
});
const permission = {
  kind: "permission",
  requestKey: "r",
  itemId: "b",
  offered: ["deny", "allow_once"],
} as const;
it("nests a waiting tool and keeps closure authoritative", async () => {
  const response = Promise.withResolvers<TransportResult>();
  const { store, push, feed } = setup({ dispatch: () => response.promise });
  push(
    { type: "item_open", itemId: "a", kind: "tool" },
    { type: "item_open", itemId: "b", parentId: "a", kind: "tool" },
    { type: "request_open", request: { ...permission, offered: [...permission.offered] } },
    { type: "ui.open" },
    { type: "ui.request", id: "view", tool: "describe_view", input: {} },
    { type: "ui.claimed", id: "view", tabId: "tab" },
    { type: "ui.answered", id: "view", ok: true },
    { type: "ui.expired", id: "later" },
  );
  expect(store.getState().rows).toMatchObject([
    { key: "a", waiting: true, steps: [{ children: [{ waiting: true }] }] },
    { key: "r" },
  ]);
  const pending = store.respond("r", { kind: "deny", message: "later" });
  push({ type: "request_closed", requestKey: "r", how: "answered", by: "policy" });
  response.resolve(err(TransportFailures.make("rejected", "late")));
  await pending;
  expect(store.getState().rows[1]).toMatchObject({ state: "answered", by: "policy" });
  expect(store.getState().rows[1]).not.toHaveProperty("refusal");
  feed.reset();
  push({ type: "settings", settings: {}, pending: { model: "m" } });
  expect(store.getState().pendingSettings).toEqual({ model: "m" });
  store.dispose();
  expect(feed.subscribers).toBe(0);
});
it("checks offered choices and form outputs", () => {
  for (const c of permissionChoices(permission))
    expect(checkDecision(permission, c.decision("feedback")).ok).toBe(true);
  const request: AgentRequest = { kind: "form", requestKey: "f", offered: [] };
  const f = formFields({
    type: "object",
    properties: { qty: { type: "integer" } },
    required: ["qty"],
  });
  if (!f.ok) throw Error();
  expect(submitDecision(f.value, { qty: 1.2 }).ok).toBe(false);
  const r = submitDecision(f.value, { qty: 2 });
  expect(r.ok && checkDecision(request, r.value).ok).toBe(true);
});
it("maps errors from dispatch", async () => {
  for (const [status, kind] of [
    [400, "invalid"],
    [401, "unauthorized"],
    [403, "forbidden"],
    [409, "offline"],
    [422, "rejected"],
  ] as const) {
    const r = await httpTransport({
      url: "/",
      fetch: async () => new Response(null, { status }),
    }).dispatch({ key: "x", command: { op: "interrupt" } });
    expect(!r.ok && r.error.kind).toBe(kind);
  }
});
it("replays suspended asks and sends answers through the ask protocol", async () => {
  const transport = memoryChatTransport();
  const { store, push, feed } = setup(transport);
  const question = {
    id: "where",
    prompt: "Where?",
    multiSelect: false,
    allowOther: true,
    options: [],
  };
  const posted = { type: "ask.posted", askId: "place", allowOther: true, questions: [question] };
  push(posted);
  const before = store.getState().rows;
  expect(before).toMatchObject([{ via: "ask", key: "place", state: "open" }]);
  feed.reset();
  push(posted);
  expect(store.getState().rows).toEqual(before);
  const d = { kind: "answer" as const, answers: { where: { selected: [], other: "Home" } } };
  expect((await store.answerAsk("place", d)).ok).toBe(true);
  expect(transport.requests).toMatchObject([
    { command: { op: "send", meta: { actor: "me", askId: "place", askAnswer: d } } },
  ]);
  push({ type: "ask.closed", askId: "place", by: "person", how: "answered", decision: d });
  expect(store.getState().rows.some((r) => r.kind === "request")).toBe(false);
});
it("replaces a request with an open proposal and shows refusal until it closes", async () => {
  const { store, push } = setup(
    memoryChatTransport([err(TransportFailures.make("rejected", "stale"))]),
    {
      products: [
        {
          prefix: "proposal.",
          key: () => "offer",
          fold: (_, r) =>
            r.body &&
            typeof r.body === "object" &&
            !Array.isArray(r.body) &&
            r.body.type === "proposal.open"
              ? r.body
              : undefined,
          standsInFor: () => "r",
        },
      ],
    },
  );
  push({ type: "request_open", request: { ...permission, offered: ["deny"] } });
  await store.respond("r", { kind: "deny", message: "later" });
  expect(store.getState().rows).toMatchObject([{ state: "open", refusal: { ns: "chat" } }]);
  push({ type: "proposal.open" });
  expect(store.getState().rows).toMatchObject([{ kind: "product", key: "offer" }]);
  push({ type: "proposal.closed" });
  expect(store.getState().rows).toMatchObject([{ state: "open", key: "r" }]);
});
it("uses the same row keys and text after a collapsed stream replay", () => {
  const { push, feed, store } = setup();
  const open = { type: "item_open", itemId: "text", kind: "text" };
  const delta = { type: "item_delta", itemId: "text", channel: "text" };
  push({ type: "item_open", itemId: "reason", kind: "reasoning" });
  push({ type: "item_open", itemId: "tool", kind: "tool" });
  expect(store.getState().rows[0]).toMatchObject({
    key: "reason",
    steps: [{ running: true }, { running: true }],
  });
  push(open, { ...delta, text: "one" }, { ...delta, text: " two" });
  const last = store.getState().rows.at(-1);
  feed.reset();
  push(open, { ...delta, text: "one two" });
  expect(store.getState().rows).toEqual([last]);
});
it("shows a policy's answer on the tool and leaves the question to a person who is asked", () => {
  const { store, push, feed } = setup();
  const kinds = () => store.getState().rows.map((r) => r.kind);
  const chain = () => store.getState().rows[0];
  feed.phase("live");
  push(
    { type: "item_open", itemId: "b", kind: "tool" },
    {
      type: "request_open",
      request: { ...permission, offered: [...permission.offered] },
      by: "policy",
    },
  );
  expect(chain()).toMatchObject({ kind: "chain", waiting: false });
  expect(kinds()).toEqual(["chain"]);
  push(
    { type: "request_closed", requestKey: "r", how: "answered", by: "policy" },
    { type: "tool_update", itemId: "b", status: "denied" },
  );
  expect(chain()).toMatchObject({ steps: [{ item: { status: "denied" } }] });
  expect(kinds()).toEqual(["chain"]);
  push({ type: "request_open", request: { ...permission, requestKey: "s", offered: ["deny"] } });
  expect(kinds()).toEqual(["chain", "request"]);
  expect(chain()).toMatchObject({ waiting: true });
  // Without a tool of its own a refusal has only its card to be seen on.
  push(
    {
      type: "request_open",
      request: { ...permission, itemId: "gone", requestKey: "u", offered: ["deny"] },
      by: "policy",
    },
    { type: "request_closed", requestKey: "u", how: "answered", by: "policy" },
  );
  const last = store.getState().rows.at(-1);
  expect(last).toMatchObject({ key: "u", state: "answered" });
  expect(last).not.toHaveProperty("unasked");
  expect(last).not.toHaveProperty("byNewMode");
});
const modeTo = (mode: string) => ({ type: "settings", settings: { mode } });
it("says that a question from before a change of mode still counts, also after a reload", () => {
  const ready = {
    type: "session_ready",
    handle: "h",
    settings: { mode: "auto" },
    offers: { modes: ["read", "auto"] },
  };
  const ask = { type: "request_open", request: { ...permission, offered: ["deny"] } };
  function after(...rows: Json[]) {
    const { store, push } = setup();
    push(...rows);
    return chatModes(store.getState())?.openQuestion;
  }
  const { store, push } = setup();
  const said = () => chatModes(store.getState())?.openQuestion;
  push(ready, modeTo("read"), ask, modeTo("read"));
  expect(said()).toBeUndefined();
  push({ type: "settings", settings: { mode: "read" }, pending: { mode: "auto" } });
  expect(said()).toBe(true);
  expect(chatModes(store.getState())).toMatchObject({ current: "read", pending: "auto" });
  push(modeTo("auto"));
  expect(said()).toBe(true);
  push({ type: "request_closed", requestKey: "r", how: "answered", by: "policy" });
  expect(said()).toBeUndefined();
  expect(store.getState().rows[0]).toMatchObject({ byNewMode: true });

  // A log may lack the mark for what the policy answered unasked, so only a change of mode in between counts.
  const old = setup();
  old.push(ready, modeTo("read"), ask);
  old.push({ type: "request_closed", requestKey: "r", how: "answered", by: "policy" });
  old.push(modeTo("auto"));
  expect(old.store.getState().rows[0]).not.toHaveProperty("byNewMode");

  expect(after(ready, ask, modeTo("read"))).toBe(true);
  expect(after(ready, modeTo("read"), ask)).toBeUndefined();
  expect(after(ready, { ...ask, by: "policy" }, modeTo("read"))).toBeUndefined();
});
it("holds a chosen setting as pending until the log or a refusal settles it", async () => {
  const { store, push } = setup(
    memoryChatTransport([ok({ status: "ok" }), ok({ status: "refused", reason: "rejected" })]),
  );
  push({ type: "settings", settings: { mode: "auto" } });
  const accepted = store.configure({ mode: "read" });
  expect(store.getState().pendingSettings).toEqual({ mode: "read" });
  await accepted;
  expect(store.getState().pendingSettings).toEqual({ mode: "read" });
  push({ type: "settings", settings: { mode: "read" } });
  expect(store.getState()).not.toHaveProperty("pendingSettings");
  await store.configure({ mode: "auto" });
  expect(store.getState()).not.toHaveProperty("pendingSettings");
  expect(store.getState().settings).toEqual({ mode: "read" });
});
