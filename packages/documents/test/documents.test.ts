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
  type DocumentState,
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
  type Replacement,
  type Report,
  ReportSchema,
  ResumeStateSchema,
  readDocumentDelta,
  rebaseRange,
  type TextBlock,
  validOffsets,
} from "../src/index.ts";
import { memoryResumeStore } from "../src/testing/resume-store.ts";

function paragraph(text: string, id = "body"): TextBlock {
  return { id, text, kind: "paragraph", marks: [] };
}
function report(text: string, note = "Note"): Report {
  return { blocks: [paragraph(text), paragraph(note, "note")] };
}
function seed(draft: Report = report("Old")): DocumentState {
  return createDocument({
    id: "report",
    author: "author",
    title: "Output",
    report: draft,
    revisionId: "one",
  });
}
function apply(state: DocumentState, command: DocumentCommand) {
  return applyDocument(state, operationFor(state, "op-" + state.generation, command));
}
function step(state: DocumentState, command: DocumentCommand): DocumentState {
  const result = apply(state, command);
  if (!result.ok) throw new Error(result.error.message);
  return DocumentStateSchema.parse(JSON.parse(JSON.stringify(result.value)));
}
function replace(id: string, before: string, after: string, from = 0): Replacement {
  return { range: { id, from, to: from + before.length }, before, after };
}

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
  state = step(state, { ...suggest, report: split, mappings });
  expect(documentStatus(state)).toEqual({ dirty: false, pending: 1 });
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

it("coalesces typing, bounds history and refuses unknown intermediate targets", () => {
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
  expect(rebaseRange(state, 3, range)).toBeNull();
  for (let i = 99; i >= 0; i--)
    state = step(state, { kind: "edit", report: report("Old" + "!".repeat(i)) });
  expect(state.history).toHaveLength(2);
  for (let i = 0; i <= historyLimit; i++)
    state = step(state, { kind: "edit", report: report("Old", i % 2 ? "x" : "y") });
  expect(state.history).toHaveLength(historyLimit);
  expect(rebaseRange(state, 0, range)).toBeNull();
  expect(projectChange(state, "p-edit").ok).toBe(false);
});

it("round-trips sparse deltas without following inherited keys or creating array holes", () => {
  const before = report("a".repeat(2000));
  const after = report("a".repeat(2000) + "!");
  const delta = DocumentDeltaSchema.parse(createDocumentDelta(before, after));
  expect(JSON.stringify(delta).length).toBeLessThan(80);
  expect(readDocumentDelta(before, delta)).toEqual(after);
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
