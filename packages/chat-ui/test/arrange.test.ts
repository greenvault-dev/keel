import { createChatStore, type ToolFormat } from "@keel-kit/chat-state";
import { memoryChatTransport } from "@keel-kit/chat-state/testing/chat-transport";
import type { LogRow } from "@keel-kit/event-log/feed";
import { memoryLogFeed } from "@keel-kit/event-log/testing/log-feed";
import { createHarnessFakes } from "@keel-kit/ui-conformance";
import { expect, it } from "vitest";
import { arrange } from "../src/arrange.ts";

type Body = LogRow["body"];
const formats: ToolFormat[] = [
  {
    name: "edit",
    family: "write",
    describe: () => ({
      activity: { data: "Edit" },
      permission: { data: "Edit?" },
      outcome: { data: "Edited" },
    }),
  },
];
/** What the rows of a chat come to, each in one word or two. */
function shown(...events: Body[]) {
  const feed = memoryLogFeed<Body>();
  const store = createChatStore({
    feed,
    clock: createHarnessFakes().clock,
    transport: memoryChatTransport([]),
    meta: () => ({}),
    key: "chat",
    ids: { next: () => "local" },
    rows: { products: [{ prefix: "result.", key: () => "result", fold: (_, r) => r.body }] },
  });
  feed.phase("live");
  feed.push(events.map((body, i) => ({ seq: i + 1, at: 1, v: 1, body })));
  const rows = arrange(store.getState(), formats).map((row) => {
    if (row.kind !== "chain") return row.kind;
    const steps = row.steps.map((step) => step.item.itemId).join("+");
    return row.working ? "working:" + steps : steps;
  });
  store.dispose();
  return rows;
}
const step = (itemId: string, family: string, name = itemId): Body => ({
  type: "item_open",
  kind: "tool",
  itemId,
  tool: { name, family, input: {} },
});
const end = (itemId: string, status = "completed"): Body => ({
  type: "item_final",
  itemId,
  status,
});
const turn: Body = { type: "turn_started", turnId: "t", clientIds: [] };
const read = [step("read", "read"), end("read")];
const ask: Body = {
  type: "request_open",
  request: {
    kind: "permission",
    requestKey: "r",
    itemId: "edit",
    offered: ["allow_once", "deny"],
    tool: { name: "edit", family: "write", input: {} },
  },
};
const answer = (kind: string): Body => ({
  type: "request_closed",
  requestKey: "r",
  how: "answered",
  by: "person",
  decision: kind === "deny" ? { kind, message: "" } : { kind, scope: "once" },
});

it("leaves the steps to a result that tells what they did", () => {
  const edit = [turn, ...read, step("edit", "write"), end("edit")];
  expect(shown(...edit)).toEqual(["working:read+edit"]);
  expect(shown(...edit, { type: "result.new" })).toEqual(
    ["result", "working"].map((k) => (k === "result" ? "product" : k)),
  );
  // Nobody has said what this one does, and this one went wrong.
  expect(shown(...read, step("x", "other"), end("x"), { type: "result.new" })).toContain("read+x");
  expect(
    shown(...read, step("edit", "write"), end("edit", "failed"), { type: "result.new" }),
  ).toEqual(["read", "edit", "product"]);
});

it("shows a step and the question about it once", () => {
  const asked = [turn, ...read, step("edit", "write"), ask];
  expect(shown(...asked)).toEqual(["read", "request"]);
  expect(shown(...asked, answer("allow"), end("edit"))).toEqual(["working:read+edit"]);
  // What was refused is never folded away with the rest.
  expect(shown(...asked, answer("deny"), end("edit", "denied"))).toEqual([
    "read",
    "edit",
    "working",
  ]);
});

const message = (delivery: string): Body => ({
  type: "item_open",
  kind: "prompt",
  itemId: delivery,
  clientId: delivery,
  content: [],
  delivery,
});

it("keeps a message that waits below what happens now", () => {
  const waiting = [turn, step("read", "read"), message("queued")];
  expect(shown(...waiting)).toEqual(["working:read", "prompt"]);
  expect(shown(turn, message("queued"))).toEqual(["working", "prompt"]);
  const steered: Body = { type: "item_final", itemId: "queued", delivery: "steered" };
  expect(shown(...waiting, end("read"), steered)).toEqual(["read", "prompt", "working"]);
});

it("says what happens now on one line, until the answer shows the steps behind it", () => {
  expect(shown(turn)).toEqual(["working"]);
  expect(shown(turn, step("read", "read"))).toEqual(["working:read"]);
  expect(shown(turn, ...read)).toEqual(["working:read"]);
  expect(shown(turn, ...read, step("look", "read"))).toEqual(["working:read+look"]);
  const text: Body = { type: "item_open", kind: "text", itemId: "answer", text: "Done" };
  expect(shown(turn, ...read, text)).toEqual(["read", "text"]);
  expect(shown(...read)).toEqual(["read"]);
});
