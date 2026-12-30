import type { Json } from "@keel-kit/base";
import { describe, expect, it } from "vitest";
import { type AgentEventBody, isStepsCall, STEPS_TOOL, stepsTool } from "../src/index.ts";
import { applyEvents, emptyTranscript, stepsOf } from "../src/transcript.ts";

const todo = { title: "Read the logs", status: "todo" };
const now = { title: "Read the logs", status: "now" };
const done = { title: "Read the logs", status: "done" };

let n = 0;
/** One finished call of the steps tool, as an engine without prefixes names it. */
function call(input: Json, more: object = {}): AgentEventBody[] {
  const itemId = `k${++n}`;
  const tool = { name: STEPS_TOOL, family: "read", server: "app", input, ...more } as const;
  return [
    { type: "item_open", itemId, kind: "tool", tool },
    { type: "item_final", itemId, status: "completed" },
  ];
}
const turn = (turnId: string): AgentEventBody => ({ type: "turn_started", turnId, clientIds: [] });
const end = (turnId: string): AgentEventBody => ({
  type: "turn_ended",
  turnId,
  outcome: "interrupted",
});
const steps = (bodies: readonly AgentEventBody[]) =>
  stepsOf(
    applyEvents(
      emptyTranscript(),
      bodies.map((body, i) => ({ seq: i + 1, at: 0, v: 1, body })),
    ),
  );

describe("stepsOf", () => {
  it("reads the latest call, whatever the engine calls the tool", () => {
    const first = [turn("t1"), ...call({ steps: [todo] })];
    expect(steps(first)).toEqual([todo]);
    const prefixed = call({ steps: [now] }, { name: `mcp__app__${STEPS_TOOL}`, family: "mcp" });
    expect(steps([...first, ...prefixed])).toEqual([now]);
    expect(steps([...first, ...call({ steps: [now] }, { name: "other" })])).toEqual([todo]);
  });

  it.each<[string, Json]>([
    ["an empty list", { steps: [] }],
    ["no list", {}],
    ["an unknown status", { steps: [{ title: "a", status: "later" }] }],
    ["a step without a title", { steps: [{ title: " ", status: "now" }] }],
  ])("%s is no list", (_, input) => {
    expect(steps([turn("t1"), ...call({ steps: [now] }), ...call(input)])).toBeUndefined();
  });

  it("keeps the list while the input of the next call still arrives", () => {
    const [opening] = call({});
    expect(steps([turn("t1"), ...call({ steps: [now] }), ...(opening ? [opening] : [])])).toEqual([
      now,
    ]);
  });

  it("takes no list from a subagent", () => {
    const [open, final] = call({ steps: [todo] });
    if (open?.type !== "item_open" || !final) throw new Error("no call");
    const nested: AgentEventBody[] = [{ ...open, parentId: "agent" }, final];
    expect(steps([turn("t1"), ...call({ steps: [now] }), ...nested])).toEqual([now]);
  });

  it("goes on through a stop and a new turn, and ends with the first turn after all are done", () => {
    const open = [turn("t1"), ...call({ steps: [done, now] }), end("t1")];
    expect(steps([...open, turn("t2")])).toEqual([done, now]);
    const finished = [turn("t1"), ...call({ steps: [done, done] }), end("t1")];
    expect(steps(finished)).toEqual([done, done]);
    expect(steps([...finished, turn("t2")])).toBeUndefined();
  });
});

it("the steps tool only reads, and tells the assistant when a list is malformed", async () => {
  const tool = stepsTool({ title: "Steps" });
  const ctx = { signal: new AbortController().signal };
  expect(tool).toMatchObject({ name: STEPS_TOOL, title: "Steps", family: "read" });
  expect((await tool.run({ steps: [now] }, ctx)).isError).toBeUndefined();
  expect((await tool.run({ steps: "all" }, ctx)).isError).toBe(true);
  expect(isStepsCall({ name: tool.name, family: "read", input: {} })).toBe(true);
  expect(isStepsCall(undefined)).toBe(false);
});
