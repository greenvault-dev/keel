import type { Json } from "@keel-kit/base";
import { fakeClock } from "@keel-kit/base/testing/clock";
import { memoryLogFeed } from "@keel-kit/event-log/testing/log-feed";
import { err, ok } from "@keel-kit/result";
import { expect, it } from "vitest";
import {
  type ChatTransport,
  createChatStore,
  createDraftStore,
  type Draft,
  type DraftStore,
  TransportFailures,
} from "../src/index.ts";
import { memoryChatTransport } from "../src/testing/chat-transport.ts";
import { threadFacts } from "../src/threads.ts";

const prompt = (
  clientId: string,
  o: { delivery?: string; author?: string; text?: string } = {},
) => ({
  type: "item_open",
  kind: "prompt",
  itemId: "item " + clientId,
  clientId,
  content: [{ type: "text", text: o.text ?? clientId }],
  meta: { author: o.author ?? "me" },
  ...(o.delivery && { delivery: o.delivery }),
});
const closed = (clientId: string, delivery: string) => ({
  type: "item_final",
  itemId: "item " + clientId,
  delivery,
});
const started = (turnId: string, ...clientIds: string[]) => ({
  type: "turn_started",
  turnId,
  clientIds,
});
const ended = (turnId: string, outcome: string, reason?: string) => ({
  type: "turn_ended",
  turnId,
  outcome,
  ...(reason && { reason }),
});
const tool = (itemId: string, name = itemId) => ({
  type: "item_open",
  kind: "tool",
  itemId,
  tool: { name, family: "read", input: { steps: [{ title: "One", status: "now" }] } },
});
const done = (itemId: string) => ({ type: "item_final", itemId, status: "completed" });
const text = (itemId: string) => ({ type: "item_open", kind: "text", itemId, text: itemId });
const waiting = [
  prompt("first"),
  started("t", "first"),
  tool("a"),
  prompt("waits", { delivery: "queued" }),
];
const stopped = [...waiting, closed("waits", "withdrawn"), ended("t", "interrupted")];

/** What every tab of one browser shares. */
function shelf() {
  const kept = new Map<string, Draft>();
  return {
    kept,
    /** One tab, which prefers its own edits. */
    tab: () =>
      createDraftStore({
        load: (key) => kept.get(key),
        save: (key, draft) => kept.set(key, draft),
      }),
  };
}
let ids = 0;
function open(
  log: Json[],
  o: { drafts?: DraftStore; transport?: ChatTransport | null; live?: boolean } = {},
) {
  const feed = memoryLogFeed<Json>();
  const transport = o.transport === undefined ? memoryChatTransport() : o.transport;
  const store = createChatStore({
    key: "chat",
    feed,
    clock: fakeClock(),
    ids: { next: () => "own " + ++ids },
    meta: () => ({ author: "me" }),
    ...(o.drafts && { drafts: o.drafts }),
    ...(transport && { transport }),
  });
  let seq = 0;
  const push = (...bodies: Json[]) =>
    feed.push(bodies.map((body) => ({ seq: ++seq, at: 0, v: 1, body })));
  push(...log);
  if (o.live !== false) feed.phase("live");
  return {
    store,
    push,
    replay() {
      seq = 0;
      feed.phase("replaying");
      feed.reset();
      push(...log);
      feed.phase("live");
    },
    feed,
    draft: () => store.getState().draft.text,
    rows: () =>
      store.getState().rows.map((row) => (row.kind === "turn" ? (row.ending ?? "ended") : row.key)),
  };
}

it("gives a withdrawn message back to the draft, before what was typed since", () => {
  const chat = open([...waiting, prompt("also", { delivery: "queued" })]);
  chat.store.setDraft({ text: "typed" });
  chat.push(closed("waits", "withdrawn"));
  chat.push(closed("also", "withdrawn"), ended("t", "interrupted"));
  expect(chat.draft()).toBe("waits\n\nalso\n\ntyped");
  expect(chat.rows()).toEqual(["first", "a", "stopped"]);
});

it("gives it back once, also to a chat that was not open, after a reload and a replayed log", () => {
  const { tab } = shelf();
  const first = open(stopped, { drafts: tab() });
  expect(first.draft()).toBe("waits");
  first.replay();
  expect(first.draft()).toBe("waits");
  first.store.setDraft({ text: "" });
  first.store.dispose();
  expect(open(stopped, { drafts: tab() }).draft()).toBe("");
});

it("gives it back once to two tabs and keeps what either of them wrote", async () => {
  const { tab, kept } = shelf();
  const one = open(waiting, { drafts: tab() }),
    two = open(waiting, { drafts: tab() }),
    late = open(waiting, { drafts: tab() });
  one.store.setDraft({ text: "typed" });
  // The tab without words of its own must not write over those of the other one.
  for (const chat of [two, one]) chat.push(closed("waits", "withdrawn"), ended("t", "interrupted"));
  expect([one.draft(), two.draft()]).toEqual(["waits\n\ntyped", "waits\n\ntyped"]);
  expect(kept.get("chat")?.text).toBe("waits\n\ntyped");

  // By the time this tab hears of it, the message has been sent again.
  await one.store.send();
  late.push(closed("waits", "withdrawn"), ended("t", "interrupted"));
  expect(late.draft()).toBe("");
});

it("leaves old messages, those of others and answers alone, and needs the whole log to say so", () => {
  expect(open([...stopped, prompt("later")]).draft()).toBe("");
  // Another message in the log does not count when it only said Continue.
  expect(open([...stopped, prompt("continue:t")]).draft()).toBe("waits");
  const others = [
    prompt("theirs", { delivery: "queued", author: "you" }),
    closed("theirs", "withdrawn"),
  ];
  expect(open(others).draft()).toBe("");
  expect(open(stopped, { transport: null }).draft()).toBe("");
  const chat = open(stopped, { live: false });
  expect(chat.draft()).toBe("");
  chat.push(prompt("later"));
  chat.feed.phase("live");
  expect(chat.draft()).toBe("");
});

it("gives back a message that is withdrawn before the log knows it, and one that could not be sent", async () => {
  const transport = memoryChatTransport([
    ok({ status: "ok", delivery: "queued" }),
    ok({ status: "ok", delivery: "withdrawn" }),
    err(TransportFailures.make("offline", "offline")),
  ]);
  const chat = open([], { transport });
  const image = { type: "image", mediaType: "image/png", data: "AAAA" } as const;
  chat.store.setDraft({ text: "one", attachments: [image] });
  await chat.store.send();
  const id = "own " + ids;
  chat.store.setDraft({ text: "typed" });
  await chat.store.withdraw(id);
  expect(chat.store.getState().draft).toMatchObject({ text: "one\n\ntyped", attachments: [image] });
  chat.push(prompt(id, { delivery: "queued", text: "one" }), closed(id, "withdrawn"));
  expect(chat.draft()).toBe("one\n\ntyped");
  await chat.store.send();
  await chat.store.withdraw("own " + ids);
  expect(chat.draft()).toBe("one\n\ntyped");
});

it("puts a waiting message at the end, and where it was read once it was", () => {
  const steered = open([...waiting, tool("b")]);
  expect(steered.rows()).toEqual(["first", "a", "waits"]);
  steered.push(done("a"), done("b"), closed("waits", "steered"), tool("c"));
  expect(steered.rows()).toEqual(["first", "a", "waits", "c"]);
  // Nothing came after it, and it still belongs to the answer that read it.
  const last = open([...waiting, done("a"), closed("waits", "steered"), ended("t", "completed")]);
  expect(last.rows()).toEqual(["first", "a", "waits", "ended"]);
  const queued = open([...waiting, text("b"), ended("t", "completed")]);
  queued.push(started("u", "waits"), text("c"));
  expect(queued.rows()).toEqual(["first", "a", "b", "ended", "waits", "c"]);
});

it("makes no row of the list of steps and does not count it", () => {
  const chat = open([started("t"), tool("a"), tool("s", "mcp__app__write_steps"), tool("b")]);
  expect(chat.store.getState().rows).toMatchObject([
    { key: "a", steps: [{ item: { itemId: "a" } }, { item: { itemId: "b" } }] },
  ]);
});

it("goes on with the last answer once, whoever asks and however often", async () => {
  const transport = memoryChatTransport();
  const one = open(stopped, { transport }),
    two = open(stopped, { transport });
  const offers = (chat: typeof one) =>
    chat.store.getState().rows.some((row) => row.kind === "turn" && row.continues);
  expect(offers(one)).toBe(true);
  const taps = [one.store.continue("Continue"), one.store.continue("Continue")];
  expect(offers(one)).toBe(false);
  expect((await Promise.all(taps)).map((r) => r.ok)).toEqual([true, false]);
  await two.store.continue("Continue");
  const [first, second] = transport.requests;
  expect(transport.requests).toHaveLength(2);
  expect(first?.command).toEqual(second?.command);
  expect(first?.command).toMatchObject({
    clientId: "continue:t",
    content: [{ type: "text", text: "Continue" }],
  });
  one.push(prompt("continue:t"), started("u", "continue:t"), ended("u", "interrupted"));
  expect(one.rows()).toEqual(["first", "a", "stopped", "continue:t", "stopped"]);
  expect(one.store.getState().rows.filter((r) => r.kind === "turn" && r.continues)).toMatchObject([
    { key: "turn:u" },
  ]);
  // A tab that has not read the log yet takes the id from the list.
  const blind = open([], { transport, live: false });
  expect((await blind.store.continue("Continue")).ok).toBe(false);
  expect((await blind.store.continue("Continue", "continue:u")).ok).toBe(true);
});

it("offers to go on after an end that leaves something to do, unless a message is on its way", async () => {
  const facts = (...log: Json[]) => threadFacts(open(log).store.getState().transcript).continues;
  const run = [started("t"), text("a")];
  for (const reason of ["lost", "limit"])
    expect(facts(...run, ended("t", "failed", reason))).toBe("continue:t");
  expect(facts(...run, ended("t", "failed"))).toBeUndefined();
  expect(facts(...run, ended("t", "completed"))).toBeUndefined();
  expect(facts(...run)).toBeUndefined();
  expect(facts(...stopped, prompt("next", { delivery: "queued" }))).toBeUndefined();
  // An id is taken only once, so after one that came to nothing it is another.
  const again = [prompt("continue:t", { delivery: "queued" }), closed("continue:t", "withdrawn")];
  expect(facts(...stopped, ...again)).toBe("continue:t:2");

  const failing = open(stopped, {
    transport: memoryChatTransport([err(TransportFailures.make("offline", "offline"))]),
  });
  await failing.store.continue("Continue");
  expect(failing.store.getState().rows.at(-1)).toMatchObject({ delivery: "send_failed" });
  await failing.store.retry("continue:t");
  expect(failing.store.getState().rows.filter((row) => row.kind === "prompt")).toHaveLength(2);
  expect(failing.draft()).toBe("waits");
});
