import { expect, it } from "vitest";
import {
  applyOnce,
  callIds,
  changeOutput,
  type DocumentCommand,
  DocumentOutputSchema,
  type DocumentState,
  documentStatus,
  draftRevision,
  operationFor,
  proposeEdit,
  resolveVersion,
  resultOutput,
  resultRevision,
  revisionNumber,
  savedRevisions,
  TaskSchema,
  TaskStartedSchema,
} from "../src/index.ts";
import { memoryDocumentStore } from "../src/testing/document-store.ts";
import { apply, report, seed, step } from "./report.ts";

const origin = { sessionKey: "task", turnId: "turn", itemId: "request" };
const later = { ...origin, turnId: "next", itemId: "continue" };
const edit = (text: string): DocumentCommand => ({ kind: "edit", report: report(text) });
const keep = (revisionId: string, result = origin): DocumentCommand => ({
  kind: "save",
  revisionId,
  at: 5,
  result,
});
/** What a tool sends for one call, against the draft that it finds. */
function sent(state: DocumentState, text: string, from = origin) {
  const { changeId, operationId } = callIds("task", "call");
  const change = { ...proposeEdit(state, changeId, "Shorten", report(text)), origin: from };
  return operationFor(state, operationId, { kind: "apply", change });
}

it("loads a stored task as before, and one with its start and what it may read", () => {
  const stored = { id: "a", title: "A", sessionKey: "a", documentIds: ["report"] };
  expect(TaskSchema.parse(stored)).toEqual(stored);
  const reads = [{ id: "other" }, { id: "logs", title: "Team logs" }];
  const started = { ...stored, startedBy: origin, reads };
  expect(TaskSchema.parse(started)).toEqual(started);
  const row = { type: "task.started", taskId: "a", sessionKey: "a", title: "A", turnId: "turn" };
  expect(TaskStartedSchema.parse(row)).toEqual(row);
});

it("keeps the result of a task beside the saved revisions, without a number", () => {
  let state = step(step(seed(), edit("Draft")), keep("result"));
  expect(state.revisions.at(-1)).toMatchObject({
    id: "result",
    at: 5,
    origins: [origin],
    reason: { kind: "result", origin },
  });
  expect(state.head).toBe("one");
  expect(documentStatus(state).dirty).toBe(true);
  expect(savedRevisions(state).map((r) => r.id)).toEqual(["one"]);
  expect(() => revisionNumber(state, "result")).toThrow();
  expect(apply(state, { kind: "approve", revisionId: "result", copyId: "copy" }).ok).toBe(false);
  // The next save counts on from the last saved one, and a change starts from that too.
  state = step(state, {
    kind: "propose",
    change: proposeEdit(state, "p", "Change", report("New")),
  });
  state = step(state, { kind: "save", revisionId: "two" });
  expect(revisionNumber(state, "two")).toBe(2);
  state = step(step(state, edit("Typed on")), {
    kind: "restore",
    revisionId: "result",
    replaceDraft: true,
    recoveryRevisionId: "kept",
  });
  expect(state.draft).toEqual(report("Draft"));
  expect(draftRevision(state)).toBeUndefined();
});

it("names the same request in the next save, whether or not a result was kept or restored before", () => {
  const changed = step(seed(), sent(seed(), "New").command);
  let state = step(changed, keep("result", later));
  const saved = () => step(state, { kind: "save", revisionId: "two" }).revisions.at(-1)?.origins;
  expect(saved()).toEqual([origin]);
  // Going back and forth needs no recovery revision, because the result holds what the draft had.
  state = step(step(state, { kind: "restore", revisionId: "one" }), {
    kind: "restore",
    revisionId: "result",
  });
  expect(state.draft).toEqual(report("New"));
  expect(saved()).toEqual([origin]);
});

it("stores no second copy of a report, and leads to the one that is there", () => {
  const saved = step(step(seed(), edit("Draft")), { kind: "save", revisionId: "two" });
  let state = step(saved, keep("result"));
  expect(state.revisions).toHaveLength(2);
  expect(resultRevision(state, origin)?.id).toBe("two");

  state = step(step(state, edit("Longer draft")), keep("result"));
  expect(resultRevision(step(state, keep("again", later)), later)?.id).toBe("result");
  // The same turn ends once, whatever was typed since.
  const typed = step(step(state, edit("Typed on")), keep("again"));
  expect(typed.revisions).toHaveLength(3);
  const output = resultOutput(typed, origin);
  expect(output && DocumentOutputSchema.parse(output)).toEqual({
    type: "document.output",
    kind: "result",
    documentId: "report",
    revisionId: "result",
    title: "Output",
    turnId: "turn",
  });
  expect(resolveVersion(typed, "result")?.report).toEqual(report("Longer draft"));
});

it("makes the change of a call once, also when it is written anew for a later draft", async () => {
  const store = memoryDocumentStore(seed());
  const load = async () => {
    const read = await store.load("report");
    if (!read.ok) throw new Error(read.error.message);
    return read.value;
  };
  const { changeId } = callIds("task", "call");
  const operation = sent(await load(), "New text");
  const first = await applyOnce(store, operation);
  const made = first.ok && changeOutput(first.value, changeId);
  expect(made).toMatchObject({ kind: "edited", changeId, turnId: "turn" });
  // The same operation gives its recorded outcome, whatever came after it.
  await store.apply(operationFor(await load(), "typed", edit("New text, typed on")));
  expect(await applyOnce(store, operation)).toEqual(first);

  const typed = await load();
  const again = await applyOnce(store, sent(typed, "Newer text"));
  expect(again).toEqual({ ok: true, value: typed });
  expect(changeOutput(typed, changeId)).toEqual(made);
  // A change of somebody else under this ID is still refused.
  expect(await applyOnce(store, sent(typed, "Newer text", later))).toMatchObject({ ok: false });
  expect(await load()).toEqual(typed);
});

it("tells a lost call what it did after the author has undone it", () => {
  const { changeId } = callIds("task", "call");
  const state = step(seed(), sent(seed(), "New").command);
  const undone = step(state, { kind: "undo", groupId: changeId + "-edit" });
  expect(undone.draft).toEqual(report("Old"));
  expect(changeOutput(undone, changeId)).toEqual(changeOutput(state, changeId));
});

it("never gives out a recorded change once the permission is gone", async () => {
  const store = memoryDocumentStore(step(seed(), sent(seed(), "New").command));
  const refused = { ok: false, error: { kind: "forbidden", message: "Denied." } } as const;
  const denied = { ...store, apply: async () => refused };
  const read = await store.load("report");
  if (read.ok) expect(await applyOnce(denied, sent(read.value, "Newer"))).toEqual(refused);
});

it("keeps two calls apart, also when their joined names read alike", () => {
  expect(callIds("a:b", "c")).not.toEqual(callIds("a", "b:c"));
  expect(callIds("a", "b")).toEqual(callIds("a", "b"));
});
