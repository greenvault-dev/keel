import type { AgentEventBody } from "@keel-kit/agent-contract";
import { fakeClock } from "@keel-kit/base/testing/clock";
import type { LogRow } from "@keel-kit/event-log/feed";
import { memoryLogFeed } from "@keel-kit/event-log/testing/log-feed";
import { expect, it } from "vitest";
import { createChatStore, type ProductFold } from "../src/index.ts";

interface Edited {
  type: "edited";
  id: string;
  turn?: string;
}
const edits: ProductFold = {
  prefix: "edited",
  key: ({ body }) => JSON.stringify(body),
  fold: (_, { body }) => body,
  turnId: (state) =>
    state && typeof state === "object" && !Array.isArray(state) && typeof state.turn === "string"
      ? state.turn
      : undefined,
};
/** The rows of a log, each by a short name. */
function shown(...bodies: (AgentEventBody | Edited)[]) {
  const feed = memoryLogFeed<LogRow["body"]>();
  const store = createChatStore({
    key: "k",
    feed,
    clock: fakeClock(),
    ids: { next: () => "id" },
    meta: () => ({}),
    rows: { products: [edits] },
  });
  feed.push(
    bodies.map((body, i) => ({ seq: i + 1, at: 0, v: 1, body: JSON.parse(JSON.stringify(body)) })),
  );
  return store
    .getState()
    .rows.map((r) =>
      r.kind === "product"
        ? JSON.parse(r.key).id
        : r.kind === "turn"
          ? r.outcome
          : r.kind === "text"
            ? r.text
            : r.key,
    );
}
const ask = (itemId: string, delivery?: "queued"): AgentEventBody => ({
  type: "item_open",
  kind: "prompt",
  itemId,
  clientId: itemId,
  content: [],
  ...(delivery && { delivery }),
});
const start = (turnId: string, prompt: string): AgentEventBody => ({
  type: "turn_started",
  turnId,
  clientIds: [prompt],
});
const answer = (text: string): AgentEventBody => ({
  type: "item_open",
  kind: "text",
  itemId: text,
  text,
});
const end = (turnId: string): AgentEventBody => ({
  type: "turn_ended",
  turnId,
  outcome: "completed",
});
const edited = (id: string, turn?: string): Edited => ({
  type: "edited",
  id,
  ...(turn && { turn }),
});

it("keeps a result with the answer that made it, whenever its event comes", () => {
  const first = [ask("Q1"), start("one", "Q1"), answer("A1"), end("one")];
  const inOrder = ["Q1", "A1", "edit", "completed", "Q2"];
  expect(shown(...first, edited("edit"), ask("Q2"))).toEqual(inOrder);
  expect(shown(...first, ask("Q2"), edited("edit"))).toEqual(inOrder);
  // Once the next answer runs, only the event itself can say which one it belongs to.
  expect(
    shown(...first, ask("Q2"), start("two", "Q2"), answer("A2"), edited("edit", "one")),
  ).toEqual([...inOrder, "A2"]);
  expect(shown(...first, edited("edit"), edited("later"))).toEqual([
    "Q1",
    "A1",
    "edit",
    "later",
    "completed",
  ]);
});
it("names the request a result stands in for", () => {
  const feed = memoryLogFeed<LogRow["body"]>();
  const store = createChatStore({
    key: "k",
    feed,
    clock: fakeClock(),
    ids: { next: () => "id" },
    meta: () => ({}),
    rows: { products: [{ ...edits, standsInFor: () => "r" }] },
  });
  feed.push([{ seq: 1, at: 0, v: 1, body: { type: "edited", id: "edit" } }]);
  expect(store.getState().rows).toMatchObject([{ kind: "product", standsInFor: "r" }]);
});
it("leaves a result in place while its answer runs", () => {
  expect(shown(ask("Q1"), start("one", "Q1"), edited("edit"), answer("A1"))).toEqual([
    "Q1",
    "edit",
    "A1",
  ]);
});
it("ends an answer before the question that waited for it", () => {
  expect(
    shown(
      ask("Q1"),
      start("one", "Q1"),
      answer("A1"),
      ask("Q2", "queued"),
      end("one"),
      edited("edit"),
    ),
  ).toEqual(["Q1", "A1", "edit", "completed", "Q2"]);
});
