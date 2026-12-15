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
  createChatStore,
  formFields,
  httpTransport,
  permissionChoices,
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

describeCatalogConformance(() => ({ namespaces: [chatCopy] }), vitestApi);
describeChatTransportConformance(memoryChatTransport, vitestApi);
describeChatTransportConformance(
  () => httpTransport({ url: "/", fetch: async () => Response.json({ status: "ok" }) }),
  vitestApi,
);
describeDraftStoreConformance(memoryDraftStore, vitestApi);
describeThreadSourceConformance(() => {
  const source = memoryThreadSource();
  return { source, change: () => source.set([]) };
}, vitestApi);
function setup(transport?: ChatTransport) {
  const feed = memoryLogFeed<Json>();
  let id = 0,
    seq = 0;
  const store = createChatStore({
    key: "x",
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
  store.setDraft({ text: "Hi" });
  await store.send();
  expect(store.getState().rows[0]).toMatchObject({ key: "1", delivery: "send_failed" });
  await store.retry("1");
  push({
    type: "item_open",
    kind: "prompt",
    clientId: "1",
    itemId: "p",
    content: [{ type: "text", text: "Hi" }],
  });
  expect(store.getState().rows.map((r) => r.key)).toEqual(["1"]);
  await store.send([{ type: "text", text: "next" }]);
  expect(store.getState().auth).toBe("expired");
  await store.withdraw("2");
  expect(store.getState().rows).toHaveLength(1);
  expect((await setup().store.interrupt()).ok).toBe(false);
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
