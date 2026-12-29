import { expect, it } from "vitest";
import {
  type DocumentCommand,
  type DocumentState,
  detachedComments,
  documentStatus,
  mapComment,
  needsRecovery,
  proposeEdit,
  type Report,
} from "../src/index.ts";
import { apply, report, seed, step } from "./report.ts";

const range = { id: "body", from: 4, to: 8 };
const note = { id: "note", text: "Confrim this", range };
const commentId = note.id;
const steps = (state: DocumentState, ...commands: DocumentCommand[]) =>
  commands.reduce(step, state);
const start = () => step(seed(report("Old text here")), { kind: "comment", comment: note });
const save = (revisionId: string): DocumentCommand => ({ kind: "save", revisionId });
const restore = (state: DocumentState, revisionId: string, recoveryRevisionId = "kept") =>
  step(state, {
    kind: "restore",
    revisionId,
    ...(needsRecovery(state) && { replaceDraft: true, recoveryRevisionId }),
  });

it("corrects, resolves, reopens and deletes a comment", () => {
  let state = step(start(), { kind: "edit-comment", commentId, text: "Confirm this" });
  state = step(state, { kind: "resolve-comment", commentId, resolved: true });
  expect(state.comments).toEqual([{ ...note, text: "Confirm this", resolved: true }]);
  expect(documentStatus(state).comments).toBe(0);
  // It follows the text, and one that loses its place holds nothing up.
  const moved = step(state, { kind: "edit", report: report("My Old text here") });
  expect(moved.comments[0]?.range).toEqual({ ...range, from: 7, to: 11 });
  const change = proposeEdit(state, "p", "Shorten", report("Old here"));
  const short = steps(state, { kind: "propose", change }, { kind: "accept", groupId: "p-edit" });
  expect(short.comments[0]?.range).toBeNull();
  expect(detachedComments(short, ["p-edit"])).toEqual([]);
  state = step(state, { kind: "resolve-comment", commentId, resolved: false });
  expect(state.comments).toEqual([{ ...note, text: "Confirm this" }]);
  expect(step(state, { kind: "delete-comment", commentId }).comments).toEqual([]);
  expect(apply(state, { kind: "edit-comment", commentId, text: "" }).ok).toBe(false);
  expect(apply(state, { kind: "delete-comment", commentId: "other" }).ok).toBe(false);
});

it("names the comments that lost their place to a change until they have one again", () => {
  const initial = start();
  const change = proposeEdit(initial, "p", "Shorten", report("Old here"));
  const state = step(initial, { kind: "apply", change });
  expect(detachedComments(state, ["p-edit"])).toEqual([commentId]);
  const placed = step(state, { kind: "reattach", commentId, range: { ...range, from: 0, to: 3 } });
  expect(detachedComments(placed, ["p-edit"])).toEqual([]);
  const undone = step(state, { kind: "undo", groupId: "p-edit" });
  expect(undone.comments).toEqual([note]);
  expect(detachedComments(undone, ["p-edit"])).toEqual([]);
  // The first revision is older than the comment and has the words it belongs to.
  const back = restore(state, initial.head);
  expect(back.comments).toEqual([note]);
  expect(restore(back, "kept").comments).toEqual(state.comments);
});

it("names a comment whose words were undone with the change that had written them", () => {
  const initial = start();
  const change = proposeEdit(initial, "p", "Extend", report("Old text over here"));
  const comment = { id: "new", text: "Sure?", range: { ...range, from: 9, to: 13 } };
  const state = steps(initial, { kind: "apply", change }, { kind: "comment", comment });
  const mappings = [{ id: comment.id, range: null }];
  const undone = step(state, { kind: "undo", groupId: "p-edit", mappings });
  expect(undone.comments.at(-1)?.range).toBeNull();
  expect(detachedComments(undone, ["p-edit"])).toEqual(["new"]);
  expect(step(undone, { kind: "redo", groupId: "p-edit" }).comments).toEqual(state.comments);
});

it("gives a comment on the words of a change its place again when the change comes back", () => {
  const initial = seed(report("Old text here"));
  const change = proposeEdit(initial, "p", "Reword", report("Old words here"));
  const comment = { ...note, range: { id: "body", from: 4, to: 9 } };
  const state = steps(initial, { kind: "apply", change }, { kind: "comment", comment });
  const mappings = [{ id: commentId, range: null }];
  const undone = step(state, { kind: "undo", groupId: "p-edit", mappings });
  expect(undone.comments[0]?.range).toBeNull();
  expect(step(undone, { kind: "redo", groupId: "p-edit" }).comments).toEqual([comment]);
});

it.each([
  ["a correction", { kind: "edit-comment", commentId, text: "Confirm" }],
  ["a resolved comment", { kind: "resolve-comment", commentId, resolved: true }],
  ["a deletion", { kind: "delete-comment", commentId }],
] as [string, DocumentCommand][])("restores a comment as it was and keeps %s", (_, command) => {
  const state = steps(start(), save("saved"), command);
  // The text is the same, and yet the draft holds something that no revision has.
  expect(needsRecovery(state)).toBe(true);
  const back = restore(state, "saved");
  expect(back.comments).toEqual([note]);
  expect(restore(back, "kept").comments).toEqual(state.comments);
});

it("does not take a deletion for saved when a younger revision still has the comment", () => {
  let state = steps(seed(report("Old text here")), { kind: "comment", comment: note }, save("two"));
  state = restore(step(state, { kind: "delete-comment", commentId }), "two", "three");
  state = step(state, { kind: "delete-comment", commentId });
  expect(needsRecovery(state)).toBe(false);
  expect(restore(restore(state, "two"), "three").comments).toEqual([]);
  // The first revision reads the same and knows nothing of the comment.
  const early = steps(
    seed(report("Old text here")),
    save("first"),
    { kind: "comment", comment: note },
    save("second"),
    { kind: "delete-comment", commentId },
  );
  expect(needsRecovery(early)).toBe(true);
});

it("reads a revision that recorded only the places of its comments", () => {
  let state = step(start(), save("saved"));
  const saved = state.revisions[1]?.locations;
  if (saved) saved.comments = [{ id: commentId, range }];
  state = steps(
    state,
    { kind: "edit-comment", commentId, text: "Confirm" },
    { kind: "reattach", commentId, range: null },
  );
  expect(restore(state, "saved").comments).toEqual([{ ...note, text: "Confirm" }]);
});

const table = (text: string): Report => ({
  blocks: [
    {
      kind: "table",
      id: "table",
      rows: [{ id: "row", cells: [{ id: "body", text, marks: [] }] }],
    },
  ],
});
const whole = (text: string) => ({ id: "body", from: 0, to: text.length });
it("keeps a comment on the figure of a cell, whichever figure stands there", () => {
  let state = seed(table("440"));
  state = step(state, { kind: "comment", comment: { ...note, range: whole("440") } });
  for (const text of ["1,470", "", "455"]) {
    state = step(state, { kind: "edit", report: table(text) });
    expect(state.comments[0]?.range).toEqual(whole(text));
  }
  const change = proposeEdit(state, "p", "Total", table("9"));
  state = step(state, { kind: "apply", change });
  expect(state.comments[0]?.range).toEqual(whole("9"));
  expect(detachedComments(state, ["p-edit"])).toEqual([]);
  state = step(state, { kind: "undo", groupId: "p-edit" });
  expect(state.comments[0]?.range).toEqual(whole("455"));
  // One on a part of it belongs to these words.
  const part = { id: "body", from: 0, to: 2 };
  expect(mapComment(table("455"), table("9"), part)).toBeNull();
});
