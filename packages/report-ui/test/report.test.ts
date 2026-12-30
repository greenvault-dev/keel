import {
  type ChangeGroup,
  claimPlaces,
  conflicts,
  createDocument,
  type DocumentCommand,
  type DocumentState,
  type DocumentStore,
  operationFor,
  proposeEdit,
  type Report,
} from "@keel-kit/documents";
import { memoryDocumentStore } from "@keel-kit/documents/testing/document-store";
import { memoryResumeStore } from "@keel-kit/documents/testing/resume-store";
import { expect, it } from "vitest";
import { changedWords, wordEdits } from "../src/change-list.ts";
import { createDraft } from "../src/draft.ts";
import { createReport, marksOf } from "../src/report.ts";

const START = "The team made 170 units.";
const END = "Keep 60 in reserve.";
const text = (first: string, second = END): Report => ({
  blocks: [
    { kind: "paragraph", id: "first", text: first, marks: [] },
    { kind: "paragraph", id: "second", text: second, marks: [] },
  ],
});
function ids(prefix: string) {
  let n = 0;
  return { next: () => prefix + ++n };
}
const word = (key: string) => expect.objectContaining({ key });
/** A report with two suggestions, the later one in the text written first. */
async function opened(more: Partial<ChangeGroup> = {}, wrap = (store: DocumentStore) => store) {
  const start = createDocument({
    id: "report",
    author: "author",
    title: "Output",
    report: text(START),
    revisionId: "one",
  });
  const inner = memoryDocumentStore(start);
  const other = ids("other");
  const stored = async (): Promise<DocumentState> => {
    const result = await inner.load(start.id);
    if (!result.ok) throw result.error;
    return result.value;
  };
  /** Someone else writes. */
  async function write(command: DocumentCommand) {
    const result = await inner.apply(operationFor(await stored(), other.next(), command));
    if (!result.ok) throw result.error;
    await report.load();
  }
  const store = wrap(inner);
  const host = { documents: store, resume: memoryResumeStore() };
  const report = createReport(createDraft(start.id, store, ids("own")), host, start.id, ids("id"));
  await report.load();
  const last = proposeEdit(start, "last", "Raise the reserve", text(START, "Keep 105 in reserve."));
  await write({ kind: "propose", change: last });
  const first = proposeEdit(
    await stored(),
    "first",
    "Correct the tally",
    text("The team made 125 units."),
  );
  await write({
    kind: "propose",
    change: { ...first, groups: first.groups.map((g) => ({ ...g, ...more })) },
  });
  const changes = () => report.get().changes.map((c) => [c.id, c.status]);
  return { report, write, stored, changes };
}

it.each([
  ["made 170 units", "made 125 units", "170", "125", 5],
  ["one two", "one two three", "", " three", 7],
  ["cat sat", "cats sat", "cat", "cats", 0],
  ["same", "same", "", "", 4],
])("cuts a change from %j to %j to whole words", (was, now, before, after, from) => {
  expect(changedWords(was, now)).toMatchObject({ before, after, from });
});

it.each([
  ["Red made 5 units in week 3.", "Red made 7 units in month 3.", ["5>7", "week>month"]],
  ["the cat and the dog", "the cat and then the dog", [">then "]],
  [
    "Red led the shift.",
    "Nobody knows who won it.",
    ["Red led the shift.>Nobody knows who won it."],
  ],
  ["same", "same", []],
])("finds the words that differ between %j and %j", (before, after, found) => {
  const edits = wordEdits(before, after);
  expect(edits.map((e) => e.before + ">" + e.after)).toEqual(found);
  for (const { from, to, before: was } of edits) expect(before.slice(from, to)).toBe(was);
  const applied = edits.reduceRight((t, e) => t.slice(0, e.from) + e.after + t.slice(e.to), before);
  expect(applied).toBe(after);
});

it("walks through the suggestions in the order of the text and closes after the last one", async () => {
  const { report, stored, changes } = await opened();
  expect(changes()).toEqual([
    ["first-edit", "open"],
    ["last-edit", "open"],
  ]);
  expect(report.get().changes[0]?.edits).toEqual([
    {
      place: word("paragraph"),
      before: "170",
      after: "125",
      range: { id: "first", from: 14, to: 17 },
    },
  ]);
  await report.open();
  expect(marksOf(report)).toEqual(["change-first-edit-0"]);
  expect(await report.accept("first-edit")).toEqual({ ok: true });
  expect(report.get().focus).toEqual({ kind: "change", id: "last-edit" });
  expect(await report.reject("last-edit")).toEqual({ ok: true });
  expect(report.get().focus).toBeUndefined();
  expect((await stored()).draft).toEqual(text("The team made 125 units."));
  expect(await report.open()).toEqual({ ok: false, reason: word("noneOpen") });
});

it("puts a suggestion behind the one it needs and says what is missing", async () => {
  const { report, changes, write } = await opened({ dependsOn: ["last-edit"] });
  const first = () => report.get().changes.find((c) => c.id === "first-edit");
  expect(changes().map(([id]) => id)).toEqual(["last-edit", "first-edit"]);
  expect(await report.accept("first-edit")).toEqual({ ok: false, reason: word("requires") });
  await report.accept("last-edit");
  expect(first()?.blocked).toBeUndefined();
  await write({ kind: "edit", report: text(START, "Keep 106 in reserve.") });
  expect(first()?.blocked).toEqual(word("editedSince"));
});

it("offers a suggestion for the current text once its words were changed", async () => {
  const { report, write, stored } = await opened();
  await write({ kind: "edit", report: text("The team made about 180 units.") });
  const change = () => report.get().changes.find((c) => c.id === "first-edit");
  expect(change()).toMatchObject({ outdated: true, edits: [{ after: "125" }] });
  // Nothing in between: the hint is gone together with the old value.
  expect(await report.accept("first-edit")).toEqual({ ok: true });
  expect((await stored()).draft).toEqual(text("The team made 125 units."));
  await report.undo("first-edit");
  expect(change()).toMatchObject({ outdated: false, status: "open", edits: [{ after: "125" }] });
});

it("refuses a suggestion whose text changed after it was shown", async () => {
  let late: (() => Promise<void>) | undefined;
  const { report, write } = await opened({}, (store) => ({
    ...store,
    async apply(operation) {
      const run = late;
      late = undefined;
      await run?.();
      return store.apply(operation);
    },
  }));
  late = () => write({ kind: "edit", report: text("The team made about 180 units.") });
  expect(await report.accept("first-edit")).toEqual({ ok: false, reason: word("outdated") });
});

it("says why a change cannot be undone, and offers one again that was", async () => {
  const { report, write } = await opened();
  await report.accept("first-edit");
  expect(await report.undo("first")).toMatchObject({ ok: true });
  expect(await report.undo("first")).toEqual({ ok: false, reason: word("undoneAlready") });
  // It waits again, as before.
  await report.accept("first-edit");
  await write({ kind: "edit", report: text("The team made 1255 units.") });
  expect(await report.undo("first-edit")).toEqual({ ok: false, reason: word("undoLate") });
});

it("makes decisions that arrive together one after the other", async () => {
  const { report, changes } = await opened();
  const answers = await Promise.all([report.accept("first-edit"), report.accept("last-edit")]);
  expect(answers).toEqual([{ ok: true }, { ok: true }]);
  expect(changes().map(([, status]) => status)).toEqual(["accepted", "accepted"]);
});

it("undoes several changes or none, and goes on after a no", async () => {
  const { report, write, changes } = await opened();
  await report.accept("first-edit");
  await report.accept("last-edit");
  await write({ kind: "edit", report: text("The team made 1255 units.", "Keep 105 in reserve.") });
  expect(await report.undo(["first", "last"])).toEqual({ ok: false, reason: word("undoTogether") });
  expect(changes().map(([, status]) => status)).toEqual(["accepted", "accepted"]);
  expect(await report.undo("last")).toMatchObject({ ok: true });
});

it("keeps the chosen words when someone else writes before them", async () => {
  const { report, write, stored } = await opened();
  report.select({ id: "second", from: 5, to: 7 });
  await write({ kind: "edit", report: text(START, "Please keep 60 in reserve.") });
  await write({ kind: "comment", comment: { id: "c", text: "Check", range: null } });
  expect(await report.attach("c", report.get().selection ?? null)).toEqual({ ok: true });
  expect((await stored()).comments).toMatchObject([{ range: { id: "second", from: 12, to: 14 } }]);
});

it("tints the words of a change and nothing between them", async () => {
  const { report, write, stored } = await opened();
  const edits = [
    { range: { id: "first", from: 4, to: 8 }, before: "team", after: "crew" },
    { range: { id: "first", from: 14, to: 17 }, before: "170", after: "125" },
  ];
  const { head, generation } = await stored();
  const groups = [{ id: "both", title: "Both", status: "pending" as const, edits }];
  const change = { id: "direct", documentId: "report", base: head, generation, groups };
  await write({ kind: "apply", change });
  expect(report.marks().flatMap((m) => (m.kind === "fresh" ? [m.range] : []))).toEqual([
    { id: "first", from: 4, to: 8 },
    { id: "first", from: 14, to: 17 },
  ]);
});

const cell = (id: string) => ({ id, text: id, marks: [] });
it("tints a block that came in as one, a table too", async () => {
  const { report, write, stored } = await opened();
  const table = {
    id: "table",
    kind: "table" as const,
    rows: [
      { id: "head", cells: [cell("Team"), cell("Units")] },
      { id: "red", cells: [cell("Red"), cell("90")] },
    ],
  };
  const { draft } = await stored();
  const change = proposeEdit(await stored(), "add", "Add", { blocks: [...draft.blocks, table] });
  await write({ kind: "apply", change });
  const tints = () =>
    report
      .marks()
      .flatMap(({ kind, range, whole }) => (kind === "fresh" ? [[range.id, whole]] : []));
  expect(tints()).toEqual([["Team", true]]);
  await report.show("add");
  expect(tints()).toEqual([["Team", true]]);
});

it("opens a suggestion that waits instead of tinting it, and shows added words at once", async () => {
  const { report, write, stored } = await opened();
  expect(await report.show(["last", "first"])).toEqual({ ok: true });
  const { focus, target } = report.get();
  expect({ focus, target }).toMatchObject({
    focus: { id: "first-edit" },
    target: [{ id: "first" }],
  });
  expect(report.marks().some(({ kind }) => kind === "fresh")).toBe(false);
  report.close();
  const more = proposeEdit(await stored(), "more", "More", text(START, END + " Checked."));
  await write({ kind: "propose", change: more });
  expect(report.marks().map((mark) => mark.replacement)).toEqual([
    undefined,
    undefined,
    " Checked.",
  ]);
});

it("takes the author's word that a sentence fits", async () => {
  const { report, write, stored } = await opened({ id: "count" });
  const claim = proposeEdit(await stored(), "claim", "Claim", text(START, "Keep 105 back."));
  const groups = claim.groups.map((g) => ({ ...g, dependsOn: ["count"] }));
  await write({ kind: "propose", change: { ...claim, groups } });
  await report.accept("count");
  await report.accept("claim-edit");
  await write({ kind: "edit", report: text("The team made 126 units.", "Keep 105 back.") });
  await report.save();
  expect(await report.approve(null)).toMatchObject({ ok: false });
  expect(await report.confirm("claim-edit")).toEqual({ ok: true });
  expect(await report.approve(null)).toEqual({ ok: true });
  const { revisions, approved } = await stored();
  expect(revisions.map((r) => r.conflicts.length)).toEqual([0, 1, 0]);
  expect(approved.at(-1)?.revisionId).toBe(revisions.at(-1)?.id);
});

it("takes back only the confirmed reading and repeats the answer in the same history", async () => {
  const { report, write, stored } = await opened();
  const totals = proposeEdit(
    await stored(),
    "totals",
    "Totals",
    text(START, "Keep 65 back. Send 105 today."),
    ["first"],
  );
  await write({ kind: "apply", change: totals });
  await write({
    kind: "edit",
    report: text("The team made 160 units.", "Keep 65 back. Send 105 today."),
  });
  const open = async () => {
    const state = await stored();
    return claimPlaces(state, conflicts(state));
  };
  const places = await open();
  const [first, second] = places;
  if (!first || !second) throw new Error("Expected two places");
  const reply = await report.confirm(first.groupIds, first.readings);
  expect(await open()).toEqual([second]);
  expect((await report.confirm(first.groupIds, first.readings)).ok).toBe(false);
  expect(await (reply.ok && reply.undo?.())).toMatchObject({ ok: true });
  expect(await open()).toEqual(places);
  expect(await report.redo()).toMatchObject({ ok: true });
  expect(await open()).toEqual([second]);
  expect(await report.undo()).toMatchObject({ ok: true });
  expect(await open()).toEqual(places);
});

it("closes the card of a change in the text once the author writes in its place", async () => {
  const { report } = await opened();
  await report.accept("first-edit");
  await report.open("first-edit");
  const type = (first: string, second = END) =>
    report.draft.command({ kind: "edit", report: text(first, second) });
  await type("The team made 125 units.", "Keep 61 in reserve.");
  expect(report.get().focus).toEqual({ kind: "change", id: "first-edit" });
  await type("The team made 130 units.", "Keep 61 in reserve.");
  expect(report.get().focus).toBeUndefined();
});

it("marks what is pointed at until it is undone", async () => {
  const { report } = await opened();
  await report.accept("first-edit");
  const pointed = () => report.marks().filter((m) => m.kind === "highlight");
  report.highlight("first");
  report.close();
  expect(pointed()).toMatchObject([{ range: { id: "first" } }]);
  await report.undo("first");
  report.close();
  expect(pointed()).toEqual([]);
});

it("shows a change the author typed as already in the text", async () => {
  const { report, write } = await opened();
  await write({ kind: "edit", report: text("The team made 125 units.") });
  const typed = report.get().changes.find((c) => c.id === "first-edit");
  expect(typed).toMatchObject({ status: "accepted", blocked: word("already") });
});

it("keeps a comment without a place when its text is replaced", async () => {
  const { report, write, stored } = await opened();
  const range = { id: "first", from: 14, to: 17 };
  await write({ kind: "comment", comment: { id: "c", text: "Check", range } });
  expect(report.get().changes[0]?.comments).toEqual(["c"]);
  expect(await report.accept("first-edit")).toEqual({ ok: true, detached: ["c"] });
  expect((await stored()).comments).toEqual([{ id: "c", text: "Check", range: null }]);
  const change = () => report.get().changes.find((c) => c.id === "first-edit");
  expect(change()?.detached).toEqual(["c"]);
  await report.undo("first");
  expect((await stored()).comments).toMatchObject([{ range }]);
  expect(change()?.detached).toEqual([]);
  // Undo costs a comment on the new words its place, and says so in the same way.
  await report.accept("first-edit");
  await write({ kind: "comment", comment: { id: "new", text: "Sure?", range } });
  expect(await report.undo("first")).toMatchObject({ ok: true, detached: ["new"] });
});

it("keeps a comment that could not be sent, and drops it once a retry delivers it", async () => {
  let down = false;
  const { report, stored } = await opened({}, (store) => ({
    ...store,
    apply: (operation) => (down ? Promise.reject(Error("Offline")) : store.apply(operation)),
  }));
  report.note({ id: "first", from: 4, to: 8 });
  report.writeNote("Which team?");
  down = true;
  expect(await report.addNote()).toEqual({ ok: false, reason: word("notSent") });
  report.close();
  expect(report.get().note).toBe("Which team?");
  down = false;
  const delivered = Promise.withResolvers<void>();
  const stop = report.draft.subscribe(() => {
    if (!report.draft.get().pending) delivered.resolve();
  });
  report.draft.retry();
  await delivered.promise;
  stop();
  expect(report.get().note).toBe("");
  expect((await stored()).comments).toMatchObject([{ text: "Which team?" }]);
});

it("tints what someone else changed, and says nothing more", async () => {
  const { report, write } = await opened();
  await write({ kind: "edit", report: text(START, "Keep 61 in reserve.") });
  expect(report.marks().filter((m) => m.kind === "fresh")).toMatchObject([
    { range: { id: "second", from: 5, to: 7 } },
  ]);
  expect(report.get().updated).toBe(false);
});

it("marks a place that was asked for apart from what changed, and closes a card on restore", async () => {
  const { report, write, stored } = await opened();
  const range = { id: "second", from: 5, to: 7 };
  await report.show([range]);
  expect(report.marks().filter((m) => m.kind !== "change")).toMatchObject([
    { kind: "place", range },
  ]);
  const { head } = await stored();
  await write({ kind: "comment", comment: { id: "c", text: "Check", range } });
  await report.open("c");
  expect(report.get().focus).toEqual({ kind: "comment", id: "c" });
  expect((await report.restore(head)).ok).toBe(true);
  expect(report.get().focus).toBeUndefined();
});

it("keeps what someone else changed until the person has seen it", async () => {
  const { report, write } = await opened();
  await write({
    kind: "comment",
    comment: { id: "c", text: "Check", range: { id: "second", from: 5, to: 7 } },
  });
  expect(report.get().news).toBeUndefined();
  await write({ kind: "edit", report: text(START, "Keep 61 in reserve.") });
  await report.draft.command({ kind: "edit", report: text(START, "Please keep 61 in reserve.") });
  const { news } = report.get();
  expect(news).toMatchObject({
    places: [{ id: "second", from: 12, to: 14 }],
    detached: ["c"],
  });
  expect(await report.show(news?.id ?? "")).toEqual({ ok: true });
  expect(report.get().target).toEqual(news?.places);
  report.dismissNews();
  expect(report.get().news).toBeUndefined();
  // A decision and an assistant's edit are changes with a row of their own.
  await write({ kind: "accept", groupId: "first-edit" });
  expect(report.get().news).toBeUndefined();
});

it("corrects, finishes and deletes a comment, and puts it back where its words are", async () => {
  const { report, write, stored } = await opened();
  const range = { id: "second", from: 5, to: 7 };
  await write({ kind: "comment", comment: { id: "c", text: "Chekc", range } });
  const marked = () => report.marks().filter((m) => m.kind === "comment").length;
  expect(await report.editComment("c", " ")).toEqual({ ok: false, reason: word("emptyComment") });
  expect(await report.editComment("c", "Check")).toEqual({ ok: true });
  await report.open("c");
  expect(await report.resolveComment("c")).toEqual({ ok: true });
  expect(report.get().focus).toBeUndefined();
  expect(marked()).toBe(0);
  await report.open("c");
  expect(marked()).toBe(1);
  await report.resolveComment("c", false);
  const answer = await report.deleteComment("c");
  expect((await stored()).comments).toEqual([]);
  await write({ kind: "edit", report: text(START, "Please keep 60 in reserve.") });
  expect(await (answer.ok && answer.undo?.())).toEqual({ ok: true });
  expect((await stored()).comments).toEqual([
    { id: "c", text: "Check", range: { ...range, from: 12, to: 14 } },
  ]);
  expect(await report.deleteComment("other")).toEqual({
    ok: false,
    reason: word("missingComment"),
  });
});
