import { applyEvents, emptyTranscript } from "@keel-kit/agent-contract/transcript";
import type { Json } from "@keel-kit/base";
import { createCopyRuntime } from "@keel-kit/copy";
import { expect, it } from "vitest";
import { chatCopy } from "../src/index.ts";
import { ThreadFactsSchema, threadFacts, threadLine, threadState } from "../src/threads.ts";

const fold = (...bodies: Json[]) =>
  applyEvents(
    emptyTranscript(),
    bodies.map((body, i) => ({ seq: i + 1, at: 0, v: 1, body })),
  );
const started = (turnId: string) => ({ type: "turn_started", turnId, clientIds: [] });
const ended = (turnId: string, outcome: string, reason?: string) => ({
  type: "turn_ended",
  turnId,
  outcome,
  ...(reason && { reason }),
});
const steps = (...statuses: string[]) => ({
  type: "item_open",
  kind: "tool",
  itemId: "steps",
  tool: {
    name: "write_steps",
    family: "read",
    input: { steps: statuses.map((status, i) => ({ title: "Step " + (i + 1), status })) },
  },
});
const ready = { type: "session_ready", handle: "h", settings: {} };
const asked = {
  type: "request_open",
  request: { kind: "permission", requestKey: "r", offered: ["deny"] },
};
/** What a list says about this log. */
function line(locale: "en" | "de", ...bodies: Json[]) {
  const runtime = createCopyRuntime({ namespaces: [chatCopy], locale });
  if (!runtime.ok) throw Error("No copy");
  return threadLine({ ...threadFacts(fold(...bodies)), unseen: 1 })
    .map((label) => ("data" in label ? label.data : runtime.value.text(label)))
    .join(" · ");
}

it("says on one line what goes on, with the step it is on or the steps that are done", () => {
  const working = [ready, started("t"), steps("done", "now", "todo", "todo")];
  expect(line("en", ...working)).toBe("Step 2 · 2 of 4");
  expect(line("en", ...working, asked)).toBe("Needs your input · 2 of 4");
  expect(line("en", ready, started("t"), steps("done", "done"))).toBe("Working… · 2 of 2");
  expect(line("en", ready, started("t"))).toBe("Working…");
  expect(line("en", ...working, ended("t", "completed"))).toBe("New answer");
  for (const [end, en, de] of [
    [ended("t", "interrupted"), "Stopped", "Angehalten"],
    [ended("t", "failed", "lost"), "Interrupted", "Unterbrochen"],
    [ended("t", "failed", "limit"), "Limit reached", "Limit erreicht"],
    [ended("t", "failed"), "Reply failed", "Antwort fehlgeschlagen"],
  ] as const) {
    expect(line("en", ...working, end)).toBe(en + " · 1 of 4 done");
    expect(line("de", ...working, end)).toBe(de + " · 1 von 4 erledigt");
  }
});

it("does not take a session that starts again for an answer that goes on", () => {
  const facts = threadFacts(fold(ready, started("t"), ended("t", "failed", "lost")));
  const state = (phase: "starting" | "backing_off" | "working" | "failed", ending = facts.ending) =>
    threadState({ phase, unseen: 0, ...(ending && { ending }) });
  expect(state("starting")).toBe("interrupted");
  expect(state("backing_off")).toBe("interrupted");
  expect(state("starting", "stopped")).toBe("working");
  expect(threadState({ phase: "starting", unseen: 0 })).toBe("working");
  expect(threadState({ phase: "backing_off", unseen: 0 })).toBeUndefined();
  expect(threadState({ phase: "failed", unseen: 1 })).toBe("failed");
  expect(ThreadFactsSchema.parse(JSON.parse(JSON.stringify(facts)))).toEqual(facts);
});

it("calls an answer new while one of its tools goes on in the background", () => {
  const tool = { name: "server", family: "shell", input: {} };
  const facts = threadFacts(
    fold(
      ready,
      started("t"),
      { type: "item_open", kind: "tool", itemId: "b", tool },
      { type: "tool_update", itemId: "b", status: "background" },
      ended("t", "completed"),
    ),
  );
  expect(threadState({ ...facts, unseen: 1 })).toBe("new_answer");
  expect(threadState({ ...facts, unseen: 0 })).toBeUndefined();
});
