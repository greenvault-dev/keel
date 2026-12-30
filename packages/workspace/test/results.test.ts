import {
  applyDocument,
  type ChangeSet,
  changeOutput,
  createDocument,
  type DocumentCommand,
  type DocumentState,
  operationFor,
} from "@keel-kit/documents";
import { expect, it } from "vitest";
import { isKept, standing, standingOfTask } from "../src/standing.ts";

const paragraph = (id: string, text: string) => ({
  id,
  kind: "paragraph" as const,
  text,
  marks: [],
});
const initial = createDocument({
  id: "report",
  title: "Output",
  author: "author",
  revisionId: "one",
  report: { blocks: [paragraph("lead", "Gold led."), paragraph("rest", "Keep 60 units.")] },
});
function step(state: DocumentState, command: DocumentCommand): DocumentState {
  const id = command.kind + state.generation;
  const result = applyDocument(state, operationFor(state, id, command));
  if (!result.ok) throw result.error;
  return result.value;
}
const edit = (id: string, from: number, before: string, after: string) => ({
  id: "change-" + id,
  title: id,
  status: "pending" as const,
  edits: [{ range: { id, from, to: from + before.length }, before, after }],
});
const change: ChangeSet = {
  id: "answer",
  documentId: "report",
  base: "one",
  generation: 0,
  groups: [edit("lead", 0, "Gold", "Blue"), edit("rest", 5, "60", "105")],
};
function made(state: DocumentState, kind: "apply" | "propose") {
  const next = step(state, { kind, change });
  const output = changeOutput(next, change.id);
  if (!output || isKept(output)) throw new Error("Missing output");
  return { next, output };
}

it("follows an edit until it is undone or its text is gone", () => {
  const { next, output } = made(initial, "apply");
  expect(standing(next, output)).toMatchObject({ places: 2, undone: [], suggested: false });
  const single = step(next, { kind: "undo", groupId: "change-lead" });
  expect(standing(single, output)).toMatchObject({ applied: ["change-rest"], places: 1 });
  const none = step(single, { kind: "undo", groupId: "change-rest" });
  expect(standing(none, output)).toMatchObject({
    applied: [],
    places: 0,
    undone: ["change-lead", "change-rest"],
  });
  const again = step(none, { kind: "redo", groupId: ["change-lead", "change-rest"] });
  expect(standing(again, output)).toMatchObject({ places: 2, undone: [] });
  const emptied = step(next, { kind: "edit", report: { blocks: [paragraph("new", "Other")] } });
  expect(standing(emptied, output)).toMatchObject({ places: 0, undone: [] });
});

it("counts the places that still have its words and the comments that lost theirs", () => {
  const noted = step(initial, {
    kind: "comment",
    comment: { id: "why", text: "Why?", range: { id: "lead", from: 0, to: 4 } },
  });
  const { next, output } = made(noted, "apply");
  expect(standing(next, output)).toMatchObject({ places: 2, comments: ["why"] });
  const typed = step(next, {
    kind: "edit",
    report: { blocks: [paragraph("lead", "Blue led."), paragraph("rest", "Keep 90 units.")] },
  });
  expect(standing(typed, output)).toMatchObject({ places: 1, comments: ["why"] });
});

it("names what an edit left open, and says when every suggestion is decided", () => {
  const typed = step(initial, {
    kind: "edit",
    report: { blocks: [paragraph("lead", "Gold led."), paragraph("rest", "Keep 80 units.")] },
  });
  const { next, output } = made(typed, "apply");
  expect(standing(next, output)).toMatchObject({
    applied: ["change-lead"],
    open: ["change-rest"],
    suggested: true,
  });
  const { next: asked, output: proposal } = made(initial, "propose");
  expect(standing(asked, proposal).open).toEqual(["change-lead", "change-rest"]);
  const decided = change.groups.reduce(
    (state, group) => step(state, { kind: "reject", groupId: group.id }),
    asked,
  );
  expect(standing(decided, proposal)).toMatchObject({ open: [], suggested: true });
  const accepted = step(asked, { kind: "accept", groupId: "change-lead" });
  const taken = step(accepted, { kind: "undo", groupId: "change-lead" });
  expect(standing(taken, proposal).open).toEqual(["change-lead", "change-rest"]);
  expect(standing(initial, proposal).suggested).toBe(false);
});

it("counts what one conversation changed in all of its turns, and nothing of another", () => {
  const from = (sessionKey: string, id: string, group: ReturnType<typeof edit>): ChangeSet => ({
    ...change,
    id,
    origin: { sessionKey, turnId: "turn-" + id, itemId: "ask-" + id },
    groups: [group],
  });
  const first = step(initial, {
    kind: "apply",
    change: from("task", "a", edit("lead", 0, "Gold", "Blue")),
  });
  const both = step(first, {
    kind: "apply",
    change: {
      ...from("task", "b", edit("rest", 5, "60", "105")),
      generation: first.generation,
    },
  });
  const other = step(both, {
    kind: "apply",
    change: {
      ...from("chat", "c", { ...edit("lead", 5, "led", "won"), id: "change-verb" }),
      generation: both.generation,
    },
  });
  const all = ["change-lead", "change-rest"];
  expect(standingOfTask(other, "task")).toMatchObject({ applied: all, places: 2, undone: [] });
  const undone = step(other, { kind: "undo", groupId: all });
  expect(standingOfTask(undone, "task")).toMatchObject({ applied: [], places: 0, undone: all });
  expect(standingOfTask(undone, "chat")).toMatchObject({ applied: ["change-verb"], places: 1 });
});
