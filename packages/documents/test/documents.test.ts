import { expect, it } from "vitest";
import {
  applyDocument,
  applyWithReceipt,
  type ChangeSet,
  compareReports,
  conflicts,
  contentAt,
  createDocument,
  createDocumentDelta,
  type DocumentCommand,
  DocumentDeltaSchema,
  DocumentFailures,
  DocumentReceiptSchema,
  DocumentStateSchema,
  documentStatus,
  draftRevision,
  editingSuggestion,
  findGroup,
  historyLimit,
  mapRange,
  operationFor,
  projectChange,
  proposeEdit,
  type Report,
  ReportSchema,
  ResumeStateSchema,
  readDocumentDelta,
  rebaseRange,
  revisionNumber,
  savedRevisions,
  validOffsets,
} from "../src/index.ts";
import { memoryResumeStore } from "../src/testing/resume-store.ts";
import { apply, paragraph, replace, report, seed, step } from "./report.ts";

it("rebases a delayed proposal and its inverse around independent typing and immutable copies", () => {
  const initial = seed(report("🔵 Old"));
  const change = proposeEdit(initial, "proposal", "Change the label", report("🔵 New"));
  let state = step(initial, { kind: "edit", report: report("A 🔵 Old") });
  state = step(state, { kind: "save", revisionId: "two" });
  state = step(state, { kind: "propose", change });
  const preview = projectChange(state, "proposal-edit");
  expect(preview).toMatchObject({ ok: true, value: { report: report("A 🔵 New") } });
  state = step(state, { kind: "accept", groupId: "proposal-edit" });
  state = step(state, { kind: "save", revisionId: "three" });
  state = step(state, { kind: "approve", revisionId: "three", copyId: "copy" });
  state = step(state, { kind: "edit", report: report("A 🔵 New!", "Keep this") });
  state = step(state, { kind: "undo", groupId: "proposal-edit" });
  expect(state.draft).toEqual(report("A 🔵 Old!", "Keep this"));
  expect(state.approved).toEqual([
    {
      id: "copy",
      revisionId: "three",
      report: report("A 🔵 New"),
      rendition: { format: "html", version: 1, title: "Output" },
    },
  ]);
  expect(initial.draft).toEqual(report("🔵 Old"));
  expect(apply(state, { kind: "restore", revisionId: "one" }).ok).toBe(false);
  expect(apply(state, { kind: "restore", revisionId: "one", replaceDraft: true }).ok).toBe(false);
  const displaced = state.draft;
  state = step(state, {
    kind: "restore",
    revisionId: "one",
    replaceDraft: true,
    recoveryRevisionId: "recovery",
  });
  expect(state.head).toBe("recovery");
  expect(state.revisions.at(-1)).toMatchObject({ parents: ["three"], report: displaced });
  expect(draftRevision(state)?.id).toBe("one");
  expect(step(state, { kind: "save", revisionId: "four" }).revisions.at(-1)?.parents).toEqual([
    "recovery",
    "one",
  ]);
});

it("projects comment movement, requires an explicit ambiguous decision and rejects stale confirmation", () => {
  let state = step(seed(report("Old leader")), {
    kind: "comment",
    comment: { id: "question", text: "Who?", range: { id: "body", from: 0, to: 3 } },
  });
  const change: ChangeSet = {
    id: "change",
    base: "one",
    documentId: state.id,
    generation: state.generation,
    groups: [
      {
        id: "leader",
        title: "New leader",
        status: "pending",
        edits: [replace("body", "Old leader", "New name")],
      },
    ],
  };
  state = step(state, { kind: "propose", change });
  expect(projectChange(state, "leader")).toMatchObject({
    ok: true,
    value: { report: report("New name"), unresolved: ["question"] },
  });
  expect(apply(state, { kind: "accept", groupId: "leader" }).ok).toBe(false);
  const mappings = [{ id: "question", range: { id: "body", from: 4, to: 8 } }];
  const preview = projectChange(state, "leader", mappings);
  const accept = { kind: "accept", groupId: "leader", mappings } as const;
  const accepted = step(state, accept);
  expect(preview).toMatchObject({
    ok: true,
    value: { comments: accepted.comments, report: accepted.draft, unresolved: [] },
  });
  expect(accepted.comments[0]?.range).toEqual(mappings[0]?.range);
  const overlap = step(state, { kind: "edit", report: report("Newer leader") });
  expect(applyDocument(overlap, operationFor(state, "chosen", accept)).ok).toBe(false);
  expect(projectChange(overlap, "leader").ok).toBe(false);
  const pending = step(overlap, {
    kind: "retarget",
    groupId: "leader",
    edits: [replace("body", "Newer", "Current")],
  });
  expect(projectChange(pending, "leader")).toMatchObject({
    ok: true,
    value: { report: report("Current leader") },
  });
});

it("keeps a single manual suggestion, split comment and view mode across reload", () => {
  const view = ResumeStateSchema.parse({ pane: "report", mode: "reviewing" });
  let state = step(seed(report("Old text")), {
    kind: "comment",
    comment: { id: "a", text: "Check", range: { id: "body", from: 4, to: 8 } },
  });
  const suggest = {
    kind: "suggest",
    id: "edit",
    title: "Revise",
    report: report("New text"),
  } as const;
  state = step(state, suggest);
  state = step(state, { ...suggest, report: state.draft });
  expect(editingSuggestion(state)).toBeUndefined();
  expect(view.mode).toBe("reviewing");
  state = step(state, suggest);
  const split = {
    blocks: [paragraph("New"), paragraph("text", "second"), paragraph("Note", "note")],
  };
  const mappings = [{ id: "a", range: { id: "second", from: 0, to: 4 } }];
  // The author goes on writing after a revision was saved.
  state = step(state, { kind: "save", revisionId: "between" });
  state = step(state, { ...suggest, report: split, mappings });
  expect(documentStatus(state)).toEqual({ dirty: false, pending: 1, comments: 1 });
  expect(editingSuggestion(state)?.id).toBe("edit");
  expect(projectChange(state, "edit-edit")).toMatchObject({
    ok: true,
    value: { report: split, comments: mappings, unresolved: [] },
  });
  state = step(state, { kind: "accept", groupId: "edit-edit" });
  expect(state.draft).toEqual(split);
  expect(state.comments[0]?.range?.id).toBe("second");
});

it("keeps group decisions and origins independent, blocking inconsistent saved revisions", () => {
  let state = seed({
    blocks: [
      paragraph("Old"),
      {
        id: "table",
        kind: "table",
        rows: [{ id: "row", cells: [{ id: "n", text: "10", marks: [] }] }],
      },
    ],
  });
  const origin = { sessionKey: "session", turnId: "turn", itemId: "item" };
  state = step(state, {
    kind: "propose",
    change: {
      id: "turn",
      documentId: state.id,
      base: "one",
      generation: 0,
      origin,
      groups: [
        { id: "amount", title: "Amount", status: "pending", edits: [replace("n", "10", "20")] },
        {
          id: "claim",
          title: "Claim",
          status: "pending",
          edits: [replace("body", "Old", "New")],
          dependsOn: ["amount"],
        },
      ],
    },
  });
  expect(apply(state, { kind: "accept", groupId: "claim" }).ok).toBe(false);
  state = step(state, { kind: "accept", groupId: "amount" });
  state = step(state, { kind: "reject", groupId: "claim" });
  expect(findGroup(state, "amount")?.status).toBe("accepted");
  expect(conflicts(state)).toEqual(["claim"]);
  state = step(state, { kind: "save", revisionId: "two" });
  expect(state.revisions.at(-1)?.origins).toEqual([origin]);
  expect(apply(state, { kind: "approve", revisionId: "two", copyId: "copy" }).ok).toBe(false);
  state = step(state, {
    kind: "retarget",
    groupId: "claim",
    edits: [replace("body", "Old", "New")],
  });
  const altered = structuredClone(state.draft);
  const cell = contentAt(altered, "n");
  if (cell) cell.text += "0";
  const changed = step(state, { kind: "edit", report: altered });
  expect(projectChange(changed, "claim").ok).toBe(false);
  state = step(state, { kind: "accept", groupId: "claim" });
  expect(conflicts(state)).toEqual([]);
  state = step(state, { kind: "save", revisionId: "three" });
  expect(state.revisions.at(-1)?.origins).toEqual([origin]);
  expect(apply(state, { kind: "approve", revisionId: "three", copyId: "copy" }).ok).toBe(true);
});

it("rejects split Unicode, repeated identities, ambiguous repeated text and forged snapshots", () => {
  expect(
    ReportSchema.safeParse({
      blocks: [{ ...paragraph("🌊"), marks: [{ from: 0, to: 1, kind: "em" }] }],
    }).success,
  ).toBe(false);
  expect(ReportSchema.safeParse({ blocks: [paragraph("A"), paragraph("B")] }).success).toBe(false);
  expect(mapRange(report("go go"), report("go"), { id: "body", from: 0, to: 2 })).toBeNull();
  const initial = seed();
  expect(
    DocumentStateSchema.safeParse({
      ...initial,
      approved: [
        {
          id: "frozen",
          revisionId: "one",
          report: report("Other"),
          rendition: { format: "html", version: 1, title: "Output" },
        },
      ],
    }).success,
  ).toBe(false);
});

it("refuses a displaced insertion on accept and on undo of a deletion", () => {
  const draft = report("Alpha beta");
  const longer = report("Alpha beta gamma");
  const split = {
    blocks: [paragraph("Alpha "), paragraph("beta", "tail"), paragraph("Note", "note")],
  };
  for (const kind of ["accept", "undo"] as const) {
    const initial = seed(kind === "accept" ? draft : longer);
    const change = proposeEdit(initial, "p", "Add detail", kind === "accept" ? longer : draft);
    const decide = { kind, groupId: "p-edit" };
    const pending = step(initial, { kind: "propose", change });
    const base = kind === "accept" ? pending : step(pending, { ...decide, kind: "accept" });
    for (const edited of [split, report("Alpha "), { blocks: [paragraph("Alpha betaNote")] }]) {
      const current = step(base, { kind: "edit", report: edited });
      expect(apply(current, decide)).toMatchObject({ ok: false, error: { kind: "conflict" } });
    }
    const prefix = step(base, { kind: "edit", report: report("New Alpha beta") });
    expect(step(prefix, decide).draft).toEqual(report("New Alpha beta gamma"));
  }
  const initial = seed(draft);
  const change = proposeEdit(initial, "p", "Add detail", longer);
  const late = step(step(initial, { kind: "edit", report: split }), { kind: "propose", change });
  expect(projectChange(late, "p-edit").ok).toBe(false);
});

it("retains the earliest ambiguous deletion inside a typing run", () => {
  const first = step(seed(report("baaaaab")), { kind: "edit", report: report("baaaaa") });
  const state = step(first, { kind: "edit", report: report("baaa") });
  expect(state.history).toHaveLength(1);
  const target = { id: "body", from: 1, to: 4 };
  expect(rebaseRange(state, first.generation, target)).toBeNull();
  expect(rebaseRange(state, 0, target)).toBeNull();
});

it("does not guess which repeated occurrence survived a restore", () => {
  const initial = seed(report("ababbabb"));
  const edited = step(initial, { kind: "edit", report: report("ababbab") });
  const change = proposeEdit(edited, "p", "Correct text", report("abaXbab"));
  const restore = {
    kind: "restore",
    revisionId: "one",
    replaceDraft: true,
    recoveryRevisionId: "recovery",
  } as const;
  const early = step(step(edited, { kind: "propose", change }), restore);
  const late = step(step(edited, restore), { kind: "propose", change });
  for (const state of [early, late]) expect(projectChange(state, "p-edit").ok).toBe(false);
});

const restoreSaved = {
  kind: "restore",
  revisionId: "saved",
  replaceDraft: true,
  recoveryRevisionId: "recovery",
} as const;

it.each([
  ["bar x foo", "bar x bar", ["Z x bar", "bar", "barQ"]],
  ["alpha beta gamma", "alpha BETA gamma", ["alpha BETA gamma delta"]],
  ["aaa bbb aaa", "aaa ccc aaa", ["aaa ccc aaaa"]],
] as const)("undo uses the accepted occurrence saved in %s", (original, accepted, edits) => {
  const initial = seed(report(original));
  const change = proposeEdit(initial, "p", "Correct text", report(accepted));
  const active = step(step(initial, { kind: "propose", change }), {
    kind: "accept",
    groupId: "p-edit",
  });
  let state = step(active, { kind: "save", revisionId: "saved" });
  for (const text of edits) state = step(state, { kind: "edit", report: report(text) });
  state = step(state, restoreSaved);
  expect(step(state, { kind: "undo", groupId: "p-edit" }).draft).toEqual(report(original));
});

it("reinstates only pending targets and comment anchors captured with that occurrence", () => {
  const saved = seed(report("bar x bar"));
  const range = { id: "body", from: 6, to: 9 };
  const proposed = step(saved, {
    kind: "propose",
    change: proposeEdit(saved, "p", "Correct text", report("bar x BAZ")),
  });
  const anchored = step(proposed, {
    kind: "comment",
    comment: { id: "earlier", text: "Check", range },
  });
  let state = step(anchored, { kind: "save", revisionId: "saved" });
  for (const text of ["Z x bar", "bar"])
    state = step(state, { kind: "edit", report: report(text) });
  const later = proposeEdit(state, "q", "Change again", report("BAZ"));
  state = step(state, { kind: "propose", change: later });
  const surviving = { id: "body", from: 0, to: 3 };
  state = step(state, {
    kind: "comment",
    comment: { id: "later", text: "Why?", range: surviving },
  });
  state = step(state, { kind: "edit", report: report("bar Q") });
  const restored = step(state, restoreSaved);
  expect(restored.comments.map((c) => c.range)).toEqual([range, null]);
  expect(projectChange(restored, "p-edit")).toMatchObject({
    ok: true,
    value: { report: report("bar x BAZ") },
  });
  expect(apply(restored, { kind: "accept", groupId: "q-edit" }).ok).toBe(false);
  const recovered = step(restored, { kind: "restore", revisionId: "recovery" });
  expect(recovered.comments[1]?.range).toEqual(surviving);
  expect(projectChange(recovered, "q-edit")).toMatchObject({
    ok: true,
    value: { report: report("BAZ Q") },
  });
});

it("reopens a proposal at its saved target after the author chose another one", () => {
  let state = seed(report("bar x bar"));
  state = step(state, {
    kind: "propose",
    change: proposeEdit(state, "p", "Update", report("bar x BAZ")),
  });
  state = step(state, { kind: "save", revisionId: "saved" });
  state = step(state, {
    kind: "retarget",
    groupId: "p-edit",
    edits: [replace("body", "bar", "BAZ")],
  });
  const result = step(state, restoreSaved);
  expect(projectChange(result, "p-edit")).toMatchObject({
    ok: true,
    value: { report: report("bar x BAZ") },
  });
  expect(rebaseRange(result, state.generation, { id: "body", from: 0, to: 3 })).toBeNull();
});

it("restores the saved decision after retargeting and refuses undo without saved coordinates", () => {
  const groupId = "p-edit";
  let state = seed(report("foo x foo"));
  const change = proposeEdit(state, "p", "Correct text", report("foo x bar"));
  state = step(step(state, { kind: "propose", change }), { kind: "accept", groupId });
  state = step(state, { kind: "save", revisionId: "saved" });
  state = step(state, { kind: "undo", groupId });
  state = step(state, { kind: "retarget", groupId, edits: [replace("body", "foo", "bar")] });
  state = step(state, { kind: "accept", groupId });
  const restored = step(state, restoreSaved);
  expect(step(restored, { kind: "undo", groupId }).draft).toEqual(report("foo x foo"));
  const legacy = structuredClone(state);
  for (const revision of legacy.revisions) delete revision.locations;
  const older = step(DocumentStateSchema.parse(legacy), restoreSaved);
  expect(older.draft).toEqual(restored.draft);
  expect(apply(older, { kind: "undo", groupId }).ok).toBe(false);
});

it("undo restores inline formatting through insertions and adjacent deletions", () => {
  const draft: Report = {
    blocks: [{ ...paragraph("ABCD"), marks: [{ kind: "strong", from: 0, to: 4 }] }],
  };
  for (const edits of [
    [replace("body", "", "x", 1)],
    [replace("body", "B", "", 1), replace("body", "C", "", 2)],
  ]) {
    const initial = seed(draft);
    const changed = step(initial, {
      kind: "propose",
      change: {
        id: "proposal",
        base: initial.head,
        generation: 0,
        documentId: initial.id,
        groups: [{ id: "letters", title: "Letters", status: "pending", edits }],
      },
    });
    const accepted = step(changed, { kind: "accept", groupId: "letters" });
    expect(step(accepted, { kind: "undo", groupId: "letters" }).draft).toEqual(initial.draft);
  }
});

it("keeps disjoint typing on a structural suggestion and blocks undo over later changes", () => {
  const initial = seed();
  const reportWithExtra = { blocks: [...initial.draft.blocks, paragraph("Extra", "extra")] };
  const change = proposeEdit(initial, "proposal", "Insert", reportWithExtra);
  let state = step(initial, { kind: "propose", change });
  state = step(state, { kind: "edit", report: report("Old", "Updated") });
  state = step(state, { kind: "accept", groupId: "proposal-edit" });
  expect(contentAt(state.draft, "note")?.text).toBe("Updated");
  const later = { blocks: [...report("Old", "Updated").blocks, paragraph("Kept", "extra")] };
  state = step(state, { kind: "edit", report: later });
  expect(apply(state, { kind: "undo", groupId: "proposal-edit" }).ok).toBe(false);
});

it("retains the saved mode after accepting and rejecting manual suggestions", async () => {
  const store = memoryResumeStore();
  const key = { taskId: null, documentId: "report", revisionId: null };
  await store.save(key, { pane: "report", mode: "reviewing" });
  let state = seed();
  for (const kind of ["accept", "reject"] as const) {
    state = step(state, { kind: "suggest", id: kind, title: "Change", report: report(kind) });
    state = step(state, { kind, groupId: kind + "-edit" });
    expect(editingSuggestion(state)).toBeUndefined();
    expect(await store.load(key)).toMatchObject({ ok: true, value: { mode: "reviewing" } });
  }
});

it("keeps a request bound to its wording and only shows a saved source on matching content", () => {
  const origin = { sessionKey: "a", turnId: "turn", itemId: "request" };
  const initial = seed();
  const change = { ...proposeEdit(initial, "proposal", "Change", report("New")), origin };
  let state = step(initial, { kind: "propose", change });
  const groupId = "proposal-edit";
  expect(
    apply(state, { kind: "retarget", groupId, edits: [replace("body", "Old", "Mine")] }).ok,
  ).toBe(false);
  state = step(state, { kind: "accept", groupId });
  state = step(state, { kind: "save", revisionId: "two" });
  expect(draftRevision(state)?.origins).toEqual([origin]);
  state = step(state, { kind: "edit", report: report("Mine") });
  expect(draftRevision(state)).toBeUndefined();
  expect(apply(state, { kind: "undo", groupId }).ok).toBe(false);
  state = step(state, {
    kind: "restore",
    revisionId: "one",
    replaceDraft: true,
    recoveryRevisionId: "recovery",
  });
  expect(draftRevision(state)?.origins).toEqual([]);
  expect(state.revisions.at(-1)?.origins).toEqual([]);
});

const table = (text: string): Report => ({
  blocks: [
    paragraph("Old"),
    {
      kind: "table",
      id: "table",
      rows: [{ id: "row", cells: [{ id: "amount", text, marks: [] }] }],
    },
  ],
});

it("refuses a deleted target and undo after the rest of a cell changed", () => {
  const initial = seed(table("10 kg"));
  const change = proposeEdit(initial, "proposal", "Quantity", table("20 kg"));
  let state = step(initial, { kind: "propose", change });
  const groupId = "proposal-edit";
  const deleted = step(state, { kind: "edit", report: report("Old") });
  expect(projectChange(deleted, groupId).ok).toBe(false);
  state = step(state, { kind: "accept", groupId });
  const edited = step(state, { kind: "edit", report: table("20 lb") });
  expect(projectChange(edited, groupId).ok).toBe(false);
  expect(apply(edited, { kind: "undo", groupId }).ok).toBe(false);
});

it("keeps combining marks inside their grapheme in offsets, marks, diffs and undo", () => {
  const word = "a\u0301";
  expect(validOffsets(word, { from: 0, to: 1 })).toBe(false);
  const accented = seed(report(word));
  expect(
    apply(accented, {
      kind: "propose",
      change: {
        id: "proposal",
        documentId: accented.id,
        base: accented.head,
        generation: 0,
        groups: [{ id: "g", title: "Word", status: "pending", edits: [replace("body", "a", "b")] }],
      },
    }),
  ).toMatchObject({ ok: false, error: { kind: "invalid" } });
  expect(
    ReportSchema.safeParse({
      blocks: [{ ...paragraph(word), marks: [{ from: 0, to: 1, kind: "em" }] }],
    }).success,
  ).toBe(false);
  expect(compareReports(report("a"), report(word))).toMatchObject([{ before: "a", after: word }]);
  const initial = seed(report("a"));
  const change = proposeEdit(initial, "accent", "Accent", report(word));
  const pending = step(initial, { kind: "propose", change });
  const accepted = step(pending, { kind: "accept", groupId: "accent-edit" });
  expect(step(accepted, { kind: "undo", groupId: "accent-edit" }).draft).toEqual(initial.draft);
});

it("keeps live pending targets beyond the bounded range history", () => {
  const initial = seed();
  const range = { id: "body", from: 0, to: 3 };
  let state = step(initial, {
    kind: "propose",
    change: proposeEdit(initial, "p", "Change", report("New")),
  });
  for (let i = 1; i <= 100; i++)
    state = step(state, { kind: "edit", report: report("Old" + "!".repeat(i)) });
  expect(state.history).toHaveLength(1);
  expect(projectChange(state, "p-edit")).toMatchObject({
    ok: true,
    value: { report: report("New" + "!".repeat(100)) },
  });
  expect(rebaseRange(state, 3, range)).toEqual(range);
  expect(rebaseRange(state, 3, { ...range, to: 5 })).toBeNull();
  for (let i = 99; i >= 0; i--)
    state = step(state, { kind: "edit", report: report("Old" + "!".repeat(i)) });
  expect(state.history).toHaveLength(2);
  for (let i = 0; i <= historyLimit; i++)
    state = step(state, { kind: "edit", report: report("Old", i % 2 ? "x" : "y") });
  expect(state.history).toHaveLength(historyLimit);
  expect(rebaseRange(state, 0, range)).toBeNull();
  expect(projectChange(state, "p-edit")).toMatchObject({
    ok: true,
    value: { report: report("New", "y") },
  });
});

function capacity(suffix: string, tally = "80", usage = "80% used"): Report {
  return {
    blocks: [
      {
        kind: "table",
        id: "table",
        rows: [{ id: "row", cells: [{ id: "units", text: tally, marks: [] }] }],
      },
      paragraph(usage, "usage"),
      paragraph("Reserve" + suffix, "reserve"),
    ],
  };
}

it("accepts untouched changes dispatched inside a typing run and rechecks every target", () => {
  let state = step(seed(capacity("")), { kind: "edit", report: capacity(" a") });
  const change: ChangeSet = {
    id: "proposal",
    base: state.head,
    documentId: state.id,
    generation: state.generation,
    groups: [
      { id: "tally", title: "Tally", status: "pending", edits: [replace("units", "80", "75")] },
      {
        id: "usage",
        title: "Usage",
        status: "pending",
        edits: [replace("usage", "80% used", "75% used")],
        dependsOn: ["tally"],
      },
      {
        id: "reserve",
        title: "Reserve",
        status: "pending",
        edits: [replace("reserve", "Reserve a", "More")],
      },
      { id: "stale", title: "Check", status: "pending", edits: [replace("units", "70", "60")] },
    ],
  };
  let suffix = " a";
  for (const letter of "bcdefgh") {
    suffix += letter;
    state = step(state, { kind: "edit", report: capacity(suffix) });
  }
  expect(state.history).toHaveLength(1);
  state = step(state, { kind: "propose", change });
  expect(projectChange(state, "reserve").ok).toBe(false);
  expect(projectChange(state, "stale").ok).toBe(false);
  const other = step(state, { kind: "edit", report: capacity(suffix, "81") });
  expect(apply(other, { kind: "accept", groupId: "tally" }).ok).toBe(false);
  state = step(state, { kind: "accept", groupId: "tally" });
  state = step(state, { kind: "accept", groupId: "usage" });
  expect(state.draft).toEqual(capacity(suffix, "75", "75% used"));
});

it("retains selective undo through edits in the same paragraph and elsewhere", () => {
  const initial = seed(report("A cat sat"));
  const change = proposeEdit(initial, "p", "Change", report("A dog sat"));
  const groupId = "p-edit";
  let state = step(step(initial, { kind: "propose", change }), { kind: "accept", groupId });
  let prefix = "",
    suffix = "",
    note = "Note";
  for (let i = 1; i <= 100; i++) {
    if (i % 3 === 0) prefix = "y" + prefix;
    else if (i % 3 === 1) suffix += "x";
    else note += "z";
    state = step(state, { kind: "edit", report: report(prefix + "A dog sat" + suffix, note) });
    if (i === 33 || i === 100) {
      expect(state.history).toHaveLength(historyLimit);
      const undone = step(state, { kind: "undo", groupId });
      expect(undone.draft).toEqual(report(prefix + "A cat sat" + suffix, note));
    }
  }
  const touched = step(state, {
    kind: "edit",
    report: report(prefix + "A dig sat" + suffix, note),
  });
  expect(apply(touched, { kind: "undo", groupId }).ok).toBe(false);
  const reverted = step(touched, { kind: "edit", report: state.draft });
  expect(apply(reverted, { kind: "undo", groupId }).ok).toBe(false);
});

it("detaches a fully replaced comment and lets the author pick the new target", () => {
  const range = { id: "body", from: 0, to: 3 };
  for (const changed of ["New cat", "Old dog"]) {
    expect(mapRange(report("Old cat"), report(changed), { ...range, to: 7 })).toBeNull();
  }
  expect(mapRange(report("137"), report("152"), range)).toBeNull();
  expect(mapRange(report("The cat sat"), report("The dog sat"), { ...range, to: 11 })).toEqual({
    ...range,
    to: 11,
  });
  let state = step(seed(), { kind: "comment", comment: { id: "thread", text: "Which?", range } });
  const change = proposeEdit(state, "p", "Change", report("New"));
  const pending = step(state, { kind: "propose", change });
  expect(projectChange(pending, "p-edit")).toMatchObject({
    ok: true,
    value: { unresolved: ["thread"] },
  });
  expect(
    step(pending, { kind: "accept", groupId: "p-edit", mappings: [{ id: "thread", range }] })
      .comments[0]?.range,
  ).toEqual(range);
  state = step(state, { kind: "edit", report: report("New") });
  expect(state.comments[0]?.range).toBeNull();
  state = step(state, { kind: "reattach", commentId: "thread", range });
  expect(state.comments[0]?.range).toEqual(range);
});

it("skips recovery when restoring an unchanged saved draft twice", () => {
  let state = step(seed(), { kind: "edit", report: report("Later") });
  state = step(state, { kind: "save", revisionId: "two" });
  state = step(state, { kind: "restore", revisionId: "one" });
  expect(documentStatus(state).dirty).toBe(false);
  state = step(state, {
    kind: "restore",
    revisionId: "two",
    replaceDraft: true,
    recoveryRevisionId: "unused",
  });
  expect(state.revisions.map((r) => r.id)).toEqual(["one", "two"]);
  expect(state.draft).toEqual(report("Later"));
});

it("round-trips sparse deltas without following inherited keys or creating array holes", () => {
  const before = report("a".repeat(2000));
  const after = report("a".repeat(2000) + "!");
  const delta = DocumentDeltaSchema.parse(createDocumentDelta(before, after));
  expect(JSON.stringify(delta).length).toBeLessThan(80);
  expect(readDocumentDelta(before, delta)).toEqual(after);
  // Values that share an object in memory stay two places in the document.
  const range = { from: 0 };
  const twice = readDocumentDelta({}, createDocumentDelta({}, { a: { range, was: range } }));
  expect(readDocumentDelta(twice, [[["a", "was", "from"], 5]])).toEqual({
    a: { range: { from: 0 }, was: { from: 5 } },
  });
  expect(readDocumentDelta(before, [[["constructor", "name"], "x"]])).toBeUndefined();
  expect(readDocumentDelta(before, [[["__proto__", "title"], "x"]])).toBeUndefined();
  expect(readDocumentDelta(before, [[["blocks", 10000], "x"]])).toBeUndefined();
});

it("returns the original outcome across a restart and reserves failed operation IDs", () => {
  let state = seed();
  const saved = new Map<string, string>();
  function write(id: string, fingerprint: string, command: DocumentCommand, denied = false) {
    const receipts = {
      get(key: string) {
        const entry = saved.get(key);
        return entry ? DocumentReceiptSchema.parse(JSON.parse(entry)) : undefined;
      },
      put(key: string, entry: unknown) {
        saved.set(key, JSON.stringify(entry));
      },
    };
    return applyWithReceipt(
      state,
      receipts,
      id,
      fingerprint,
      () => {
        const result = apply(state, command);
        if (result.ok) state = result.value;
        return result;
      },
      denied ? DocumentFailures.make("forbidden", "Denied.") : undefined,
    );
  }
  const bad = { kind: "save", revisionId: "one" } as const;
  const failed = write("failed", "original", bad);
  expect(failed).toMatchObject({ ok: false, error: { kind: "conflict" } });
  const command = { kind: "edit", report: report("First") } as const;
  const first = write("one", "original", command);
  expect(write("one", "original", command, true)).toMatchObject({
    ok: false,
    error: { kind: "forbidden" },
  });
  expect(write("denied", "original", command, true)).toMatchObject({
    ok: false,
    error: { kind: "forbidden" },
  });
  expect(write("denied", "changed", command)).toMatchObject({
    ok: false,
    error: { kind: "invalid" },
  });
  const early = write("two", "original", { kind: "edit", report: report("Second") });
  const third = write("three", "original", { kind: "edit", report: report("Third") });
  for (let i = 0; i < 30; i++)
    write(String(i), "key", { kind: "edit", report: report("Third" + "x".repeat(i)) });
  expect(write("failed", "changed", command)).toMatchObject({
    ok: false,
    error: { kind: "invalid" },
  });
  expect(write("failed", "original", bad)).toEqual(failed);
  expect(write("one", "original", command)).toEqual(first);
  expect(write("two", "original", { kind: "edit", report: report("Second") })).toEqual(early);
  expect(write("three", "original", { kind: "edit", report: report("Third") })).toEqual(third);
  expect(state.generation).toBe(33);
});

it("does not count the empty text that a new report starts from", () => {
  const blank = createDocument({
    id: "new",
    title: "New",
    author: "author",
    revisionId: "start",
    report: report("", ""),
  });
  expect(savedRevisions(blank)).toEqual([]);
  const typed = step(blank, { kind: "edit", report: report("Text", "") });
  const saved = step(typed, { kind: "save", revisionId: "own" });
  expect(savedRevisions(saved).map((r) => [r.id, revisionNumber(saved, r.id)])).toEqual([
    ["own", 1],
  ]);
  const approved = step(blank, { kind: "approve", revisionId: "start", copyId: "copy" });
  const later = step(approved, { kind: "edit", report: report("Text", "") });
  const both = step(later, { kind: "save", revisionId: "own" });
  expect(revisionNumber(both, "own")).toBe(2);
});
