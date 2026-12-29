import { expect, it } from "vitest";
import {
  type DocumentCommand,
  type DocumentState,
  documentStatus,
  findGroup,
  needsRecovery,
  projectChange,
  proposeEdit,
} from "../src/index.ts";
import { apply, paragraph, replace, report, seed, step } from "./report.ts";

const range = (from: number, to: number) => ({ id: "body", from, to });
const groupId = "p-edit";
const propose = (state: DocumentState, text: string, id = "p"): DocumentCommand => ({
  kind: "propose",
  change: proposeEdit(state, id, "Change", report(text)),
});
const save = (state: DocumentState, revisionId: string) =>
  step(state, { kind: "save", revisionId });
/** Restore like a host does: with a recovery revision only when the package asks for one. */
function restore(state: DocumentState, revisionId: string, recoveryRevisionId = "recovery") {
  return step(state, {
    kind: "restore",
    revisionId,
    ...(needsRecovery(state) && { replaceDraft: true, recoveryRevisionId }),
  });
}
const accepted = (state: DocumentState, id = groupId) =>
  step(state, { kind: "accept", groupId: id }).draft;

const comment = { id: "note", text: "Why?", range: range(9, 13) };
it.each([
  ["a moved comment", (s) => step(s, { kind: "reattach", commentId: "saved", range: range(4, 8) })],
  [
    "a retargeted proposal",
    (s) => step(s, { kind: "retarget", groupId, edits: [replace("body", "text", "words", 4)] }),
  ],
] as [string, (s: DocumentState) => DocumentState][])(
  "keeps %s in a recovery revision although the text is unchanged",
  (_, change) => {
    let state = seed(report("Old text here"));
    state = step(state, { kind: "comment", comment: { ...comment, id: "saved" } });
    state = save(step(state, propose(state, "New text here")), "saved");
    state = change(state);
    expect(documentStatus(state).dirty).toBe(false);
    expect(apply(state, { kind: "restore", revisionId: "saved" })).toMatchObject({
      ok: false,
      error: { kind: "conflict" },
    });
    const back = restore(restore(state, "saved"), "recovery");
    expect(back.comments).toEqual(state.comments);
    for (const { id } of state.changes.flatMap((c) => c.groups))
      expect(accepted(back, id)).toEqual(accepted(state, id));
  },
);

it.each([
  ["Old text here today", range(9, 13)],
  // A second place with these words, and none at all.
  ["Old here, here", null],
  ["Old text", null],
])(
  "keeps the place of a later comment when %j is restored and its words stand there",
  (text, kept) => {
    let state = save(seed(report(text)), "saved");
    state = save(step(state, { kind: "edit", report: report("Old text here") }), "latest");
    state = step(state, { kind: "comment", comment });
    const restored = restore(state, "saved");
    expect(restored.comments).toEqual([{ ...comment, range: kept }]);
    // Nothing is lost on the way: where its words are missing, a recovery revision knows the place.
    const back = kept ? "latest" : "recovery";
    expect(restore(restored, back).comments).toEqual([comment]);
  },
);

it.each([
  // The words it was written for, the draft it was written in, and whether they stand in the revision too.
  ["Old text here", "Old words here", true],
  ["Old text here today", "Old words here today", true],
  ["Old lines here", "Old words here", false],
])("keeps the place of a later proposal for %j where its words stand", (draft, wanted, stands) => {
  let state = save(seed(report("Old text here")), "saved");
  state = step(state, { kind: "edit", report: report(draft) });
  state = step(state, propose(state, wanted, "q"));
  const restored = restore(state, "saved");
  expect(apply(restored, { kind: "accept", groupId: "q-edit" }).ok).toBe(stands);
  if (stands) expect(accepted(restored, "q-edit")).toEqual(report("Old words here"));
  else expect(accepted(restore(restored, "recovery"), "q-edit")).toEqual(report(wanted));
});

it.each(["accept", "reject"] as const)("reopens a saved proposal after a later %s", (kind) => {
  let state = seed(report("Old text here"));
  state = save(step(state, propose(state, "New text here")), "saved");
  state = step(state, {
    kind: "retarget",
    groupId,
    edits: [replace("body", "here", "THERE", 9)],
  });
  state = step(state, { kind, groupId });
  const restored = restore(state, "saved");
  expect(findGroup(restored, groupId)?.status).toBe("pending");
  expect(accepted(restored)).toEqual(report("New text here"));
  const back = restore(restored, "recovery");
  expect(findGroup(back, groupId)).toMatchObject({
    status: kind === "accept" ? "accepted" : "rejected",
    edits: [{ after: "THERE" }],
  });
});

it("still asks for a new target when the saved proposal had lost its own", () => {
  let state = seed(report("Old text here"));
  state = step(state, propose(state, "New text here"));
  state = save(step(state, { kind: "edit", report: report("Text here") }), "saved");
  state = step(state, { kind: "retarget", groupId, edits: [replace("body", "Text", "New text")] });
  state = restore(step(state, { kind: "accept", groupId }), "saved");
  expect(findGroup(state, groupId)?.status).toBe("pending");
  expect(apply(state, { kind: "accept", groupId }).ok).toBe(false);
});

it("restores a structural proposal and its later plain wording, each in its own revision", () => {
  const longer = { blocks: [paragraph("Intro", "intro"), ...report("Old text").blocks] };
  let state = seed(report("Old text"));
  state = step(state, { kind: "suggest", id: "p", title: "Intro", report: longer });
  state = save(state, "saved");
  state = step(state, { kind: "retarget", groupId, edits: [replace("body", "Old", "Fresh")] });
  const restored = restore(state, "saved");
  expect(accepted(restored)).toEqual(longer);
  expect(accepted(restore(restored, "recovery"))).toEqual(report("Fresh text"));
});

it("keeps a rejection that only the present draft knows, and nothing when nothing would be lost", () => {
  let state = seed(report("Old text"));
  state = save(step(state, propose(state, "New text")), "saved");
  state = restore(state, "one");
  expect(state.revisions).toHaveLength(2);
  // Walking between saved versions adds nothing to the history either.
  expect(needsRecovery(state)).toBe(false);
  state = restore(step(state, { kind: "reject", groupId }), "saved");
  expect(findGroup(state, groupId)?.status).toBe("pending");
  expect(state.revisions.at(-1)).toMatchObject({
    id: "recovery",
    locations: { closed: [{ id: groupId, status: "rejected" }] },
  });
});

const suggest = (state: DocumentState, id: string, text: string) =>
  step(state, { kind: "suggest", id, title: id, report: report(text) });
it("closes a newer author suggestion when a saved one reopens", () => {
  let state = save(suggest(seed(report("Old text here")), "first", "New text here"), "saved");
  state = step(state, { kind: "reject", groupId: "first-edit" });
  state = suggest(state, "second", "Old text there");
  const restored = restore(state, "saved");
  expect(restored.changes.map((c) => c.groups[0]?.status)).toEqual(["pending", "undone"]);
  const back = restore(restored, "recovery");
  expect(projectChange(back, "second-edit")).toMatchObject({
    ok: true,
    value: { report: report("Old text there") },
  });
});

it("reads a revision that recorded only the targets of an open proposal", () => {
  let state = seed(report("Old text"));
  state = save(step(state, propose(state, "New text")), "saved");
  state = step(state, { kind: "accept", groupId });
  const locations = state.revisions[1]?.locations;
  if (locations) locations.pending = [{ id: groupId, generation: 0, targets: [range(0, 3)] }];
  expect(accepted(restore(state, "saved"))).toEqual(report("New text"));
});

it("says when and why a revision and an approved copy were made", () => {
  let state = step(seed(report("Old")), { kind: "save", revisionId: "two", at: 10 });
  state = step(state, { kind: "approve", revisionId: "two", copyId: "copy", at: 20 });
  state = step(state, { kind: "edit", report: report("New") });
  const command = { kind: "restore", revisionId: "one", replaceDraft: true } as const;
  state = step(state, { ...command, recoveryRevisionId: "kept", at: 30 });
  expect(state.revisions).toMatchObject([
    { id: "one" },
    { id: "two", at: 10, reason: { kind: "saved" } },
    { id: "kept", at: 30, reason: { kind: "kept", before: "one" } },
  ]);
  expect(state.approved).toMatchObject([{ id: "copy", at: 20 }]);
  // Without a time it says nothing about it.
  expect(save(state, "later").revisions.at(-1)).not.toHaveProperty("at");
});
