import { expect, it } from "vitest";
import {
  type ChangeGroup,
  type ChangeSet,
  changeOutput,
  conflicts,
  contentAt,
  DocumentOutputSchema,
  type DocumentState,
  documentStatus,
  findGroup,
  historyLimit,
  isApplied,
  isPresent,
  numericColumn,
  operationFor,
  placeCount,
  projectChange,
  proposeEdit,
  type Report,
  standingWords,
} from "../src/index.ts";
import { memoryDocumentStore } from "../src/testing/document-store.ts";
import { apply, paragraph, replace, report, seed, step } from "./report.ts";

const origin = { sessionKey: "session", turnId: "turn", itemId: "request" };
type Edit = Pick<ChangeGroup, "id" | "edits"> & Partial<ChangeGroup>;
/** A change that an assistant wrote against this state. */
function written(state: DocumentState, ...groups: Edit[]): ChangeSet {
  return {
    id: "answer",
    documentId: state.id,
    base: state.head,
    generation: state.generation,
    origin,
    groups: groups.map((g) => ({ title: g.id, status: "pending", ...g })),
  };
}
const type = (state: DocumentState, text: string, note?: string) =>
  step(state, { kind: "edit", report: report(text, note) });

it("changes the draft at once and takes back only that edit after later typing", () => {
  const initial = seed(report("A cat sat"));
  const change = written(
    initial,
    { id: "animal", edits: [replace("body", "cat", "dog", 2)] },
    { id: "note", edits: [replace("note", "Note", "Source")], dependsOn: ["animal"] },
  );
  let state = step(initial, { kind: "apply", change });
  expect(state.draft).toEqual(report("A dog sat", "Source"));
  expect(state.changes).toMatchObject([{ origin, groups: [{ status: "accepted" }, {}] }]);
  expect(changeOutput(state, "answer")).toEqual(
    DocumentOutputSchema.parse({
      type: "document.output",
      kind: "edited",
      documentId: "report",
      revisionId: "one",
      revisionNumber: 1,
      title: "Output",
      changeId: "answer",
      turnId: origin.turnId,
      applied: [
        { id: "animal", title: "animal" },
        { id: "note", title: "note" },
      ],
      suggested: [],
    }),
  );
  state = type(state, "Today a dog sat down. A dog sat", "Source");
  state = type(state, "Today a dog sat down. A dog sat", "Source!");
  const groupId = ["animal", "note"];
  const undone = step(state, { kind: "undo", groupId });
  expect(undone.draft).toEqual(report("Today a dog sat down. A cat sat", "Note!"));
  // A preview of the list works as well when one of them is undone already.
  const single = step(state, { kind: "undo", groupId: "animal" });
  expect(projectChange(single, groupId)).toMatchObject({ value: { report: undone.draft } });
  expect(apply(single, { kind: "undo", groupId: ["note", "unknown"] }).ok).toBe(false);
  // One place was changed since. The other stays as it is too.
  const changed = type(state, "Today a dog sat down. A dig sat", "Source!");
  expect(apply(changed, { kind: "undo", groupId })).toMatchObject({
    ok: false,
    error: { kind: "conflict", message: "This text was changed later. Nothing was undone." },
  });
});

it.each(["Costs are 235", "Costs are 1753", "Costs are 17"])(
  "refuses to undo one digit of a number that became another: %s",
  (typed) => {
    const initial = seed(report("Costs are 170"));
    const change = written(initial, { id: "cost", edits: [replace("body", "0", "5", 12)] });
    const state = step(initial, { kind: "apply", change });
    expect(apply(type(state, typed), { kind: "undo", groupId: "cost" }).ok).toBe(false);
    const later = step(type(state, "Costs are 175, or so"), { kind: "undo", groupId: "cost" });
    expect(later.draft).toEqual(report("Costs are 170, or so"));
  },
);

it("undoes two edits of the same words in reverse order", () => {
  const initial = seed(report("A cat sat"));
  const first = written(initial, { id: "first", edits: [replace("body", "cat", "dog", 2)] });
  let state = step(initial, { kind: "apply", change: first });
  const second = written(state, { id: "second", edits: [replace("body", "dog", "fox", 2)] });
  state = step(state, { kind: "apply", change: { ...second, id: "again" } });
  state = type(state, "A fox sat down");
  expect(apply(state, { kind: "undo", groupId: "first" }).ok).toBe(false);
  state = step(state, { kind: "undo", groupId: "second" });
  state = step(state, { kind: "undo", groupId: "first" });
  expect(state.draft).toEqual(report("A cat sat down"));
});

it("adds and removes blocks beside blocks the author added, and undoes it exactly", () => {
  const [a, b, c] = [paragraph("A", "a"), paragraph("B", "b"), paragraph("C", "c")];
  const [mine, more, added] = [paragraph("M", "m"), paragraph("O", "o"), paragraph("N", "n")];
  const initial = seed({ blocks: [a, b, c] });
  const change = proposeEdit(initial, "answer", "Swap", { blocks: [a, added, c] });
  let state = step(initial, { kind: "edit", report: { blocks: [a, b, mine, c, more] } });
  const typed = state.draft;
  state = step(state, { kind: "apply", change });
  expect(state.draft).toEqual({ blocks: [a, mine, added, c, more] });
  const groupId = "answer-edit";
  expect(step(state, { kind: "undo", groupId }).draft).toEqual(typed);
  const later = step(state, { kind: "edit", report: { blocks: [a, mine, added, c] } });
  expect(step(later, { kind: "undo", groupId }).draft).toEqual({ blocks: [a, b, mine, c] });
  // The author rewrote the block that the change removes.
  const other = step(initial, { kind: "edit", report: { blocks: [a, paragraph("B2", "b"), c] } });
  expect(step(other, { kind: "apply", change }).draft).toEqual(other.draft);
});

it("accepts, undoes and accepts again a suggestion that adds a block", () => {
  const [a, b, note] = [paragraph("A", "a"), paragraph("B", "b"), paragraph("Source", "n")];
  const initial = seed({ blocks: [a, b] });
  const change = proposeEdit(initial, "answer", "Note", { blocks: [a, b, note] });
  const groupId = "answer-edit";
  // What it adds is read from its two shapes.
  const bare = { ...change, groups: change.groups.map((g) => ({ ...g, edits: [] })) };
  let state = step(initial, { kind: "propose", change: bare });
  expect(state.changes).toEqual([change]);
  for (const text of ["A", "Another"]) {
    // Typing in another block does not stand in the way.
    const mine = { blocks: [{ ...a, text }, b] };
    state = step(state, { kind: "edit", report: mine });
    state = step(state, { kind: "accept", groupId });
    expect(state.draft.blocks.map((block) => block.id)).toEqual(["a", "b", "n"]);
    state = step(state, { kind: "undo", groupId });
    expect(state.draft).toEqual(mine);
    state = step(state, { kind: "retarget", groupId });
  }
  state = step(step(state, { kind: "accept", groupId }), {
    kind: "edit",
    report: { blocks: [a, b, paragraph("My source", "n")] },
  });
  expect(apply(state, { kind: "undo", groupId }).ok).toBe(false);
});

const spot = (from: number, to: number) => [{ id: "body", from, to }];
it.each([
  // The text of the author after the edit, and where the words of the edit stand.
  ["Costs are 175 now", true, spot(10, 13)],
  ["In May costs are 175, or so", true, spot(17, 20)],
  ["Costs are 999 now", false, [null]],
  ["Costs are 175 and not 175", true, [null]],
])("finds the words of an edit in %j", (typed, present, places) => {
  const initial = seed(report("Costs are 170 now"));
  const change = written(initial, { id: "cost", edits: [replace("body", "0", "5", 12)] });
  let state = step(initial, { kind: "apply", change });
  expect(findGroup(state, "cost")).toMatchObject({
    direct: true,
    words: [{ before: "170", after: "175" }],
  });
  state = type(state, typed);
  const group = findGroup(state, "cost");
  expect(group && standingWords(state, group)).toEqual(places);
  expect(group && placeCount(state, group)).toBe(places.filter((place) => place).length);
  expect(group && isPresent(state, group)).toBe(present);
});

it("marks nothing for an undone edit while its number reads otherwise", () => {
  const initial = seed(report("Costs are 170 now"));
  const change = written(initial, { id: "cost", edits: [replace("body", "0", "5", 12)] });
  let state = step(step(initial, { kind: "apply", change }), { kind: "undo", groupId: "cost" });
  const places = () => {
    const group = findGroup(state, "cost");
    return group && standingWords(state, group);
  };
  expect(findGroup(state, "cost")?.direct).toBe(true);
  expect(places()).toEqual(spot(10, 13));
  state = type(state, "Costs are 175 now");
  expect(places()).toEqual([null]);
  // One that is accepted later was asked about.
  state = step(type(state, "Costs are 170 now"), { kind: "retarget", groupId: "cost" });
  state = step(state, { kind: "accept", groupId: "cost" });
  expect(findGroup(state, "cost")).not.toHaveProperty("direct");
});

it("leaves the author's text and keeps the colliding part and its dependants as suggestions", () => {
  const initial = seed({
    blocks: [paragraph("The cat sat"), paragraph("Note", "note"), paragraph("End", "end")],
  });
  const change = written(
    initial,
    { id: "animal", edits: [replace("body", "cat", "dog", 4)] },
    { id: "follows", edits: [replace("note", "Note", "Dog")], dependsOn: ["animal"] },
    { id: "free", edits: [replace("end", "End", "Close")] },
  );
  for (const typed of ["The bird sat", "The cats sat"]) {
    const body = { blocks: [paragraph(typed), ...initial.draft.blocks.slice(1)] };
    let state = step(initial, { kind: "edit", report: body });
    state = step(state, { kind: "apply", change });
    expect(state.draft.blocks.map((b) => "text" in b && b.text)).toEqual([typed, "Note", "Close"]);
    expect(changeOutput(state, "answer")).toMatchObject({
      kind: "edited",
      applied: [{ id: "free" }],
      suggested: [{ id: "animal" }, { id: "follows" }],
    });
  }
});

it("turns a direct edit into a suggestion while the report takes suggestions only", () => {
  let state = step(seed(), { kind: "configure", suggestOnly: true });
  const change = written(state, { id: "word", edits: [replace("body", "Old", "New")] });
  state = step(state, { kind: "apply", change });
  expect(state.draft).toEqual(report("Old"));
  expect(changeOutput(state, "answer")?.kind).toBe("proposed");
  state = step(state, { kind: "accept", groupId: "word" });
  expect(state.draft).toEqual(report("New"));
  expect(step(state, { kind: "configure", suggestOnly: false })).not.toHaveProperty("suggestOnly");
});

it("applies a retried edit once", async () => {
  const state = seed();
  const store = memoryDocumentStore(state);
  const change = written(state, { id: "word", edits: [replace("body", "Old", "New")] });
  const operation = operationFor(state, "edit", { kind: "apply", change });
  const first = await store.apply(operation);
  const typed = first.ok
    ? operationFor(first.value, "type", { kind: "edit", report: report("New one") })
    : operation;
  await store.apply(typed);
  expect(await store.apply(operation)).toEqual(first);
  expect(await store.load(state.id)).toMatchObject({ value: { draft: report("New one") } });
});

it("undoes neighbouring deletions in their order and returns a comment to its place", () => {
  let state = step(seed(report("one two three")), {
    kind: "comment",
    comment: { id: "c", text: "Why?", range: { id: "body", from: 4, to: 7 } },
  });
  const before = state;
  const change = written(
    state,
    { id: "second", edits: [replace("body", "two ", "", 4)] },
    { id: "first", edits: [replace("body", "one ", "")] },
  );
  state = step(state, { kind: "apply", change });
  expect(state).toMatchObject({ draft: report("three"), comments: [{ range: null }] });
  state = step(state, { kind: "undo", groupId: ["second", "first"] });
  expect(state.draft).toEqual(before.draft);
  expect(state.comments).toEqual(before.comments);
});

const tally = (gold: string, total = "300"): Report => ({
  blocks: [
    {
      kind: "table",
      id: "table",
      rows: [
        { id: "a", cells: [{ id: "gold", text: gold, marks: [] }] },
        { id: "b", cells: [{ id: "total", text: total, marks: [] }] },
      ],
    },
    paragraph("Gold leads"),
  ],
});
it("finds the words of an edit however long ago it was made", () => {
  const initial = seed(tally("0"));
  const change = written(
    initial,
    { id: "word", edits: [replace("body", "", "en", 4)] },
    { id: "sum", edits: [replace("total", "300", "9")] },
  );
  let state = step(initial, { kind: "apply", change });
  // More steps than the history keeps.
  for (let n = 1; n <= historyLimit + 1; n++) {
    const { blocks } = tally(String(n), "9");
    state = step(state, {
      kind: "edit",
      report: { blocks: [...blocks.slice(0, 1), paragraph(`Golden leads by ${n}`)] },
    });
  }
  const found = (id: string) => {
    const group = findGroup(state, id);
    return group && [standingWords(state, group), isPresent(state, group)];
  };
  expect(found("word")).toEqual([[{ id: "body", from: 0, to: 6 }], true]);
  expect(found("sum")).toEqual([[{ id: "total", from: 0, to: 1 }], true]);
});

it("brings a suggestion back with its text and counts it as applied once its result is typed", () => {
  const initial = seed(tally("170"));
  const change = written(
    initial,
    { id: "gold", edits: [replace("gold", "170", "125")] },
    { id: "claim", edits: [replace("body", "Gold", "Blue")], dependsOn: ["gold"] },
  );
  const open = step(initial, { kind: "propose", change });
  const touched = step(open, { kind: "edit", report: tally("17") });
  expect(projectChange(touched, "gold").ok).toBe(false);
  const returned = step(touched, { kind: "edit", report: tally("170") });
  expect(step(returned, { kind: "accept", groupId: "gold" }).draft).toEqual(tally("125"));

  let state = step(touched, { kind: "edit", report: tally("125") });
  const gold = findGroup(state, "gold");
  expect(gold && isApplied(state, gold)).toBe(true);
  expect(documentStatus(state).pending).toBe(1);
  state = step(state, { kind: "accept", groupId: "claim" });
  expect(conflicts(state)).toEqual([]);
  // The figure is the author's own text, so undo after accepting it does not touch it.
  state = step(state, { kind: "accept", groupId: "gold" });
  state = step(state, { kind: "undo", groupId: "gold" });
  expect(contentAt(state.draft, "gold")?.text).toBe("125");
});

it.each([
  ["go go go", 3, "go go", "go go go", true],
  ["go go go", 3, "go go", "go go stop", false],
  ["a cat sat", 2, "a dot sat", "a cat sat down", true],
  ["a cat sat", 2, "say", "a catalogue sat", false],
])("finds a place in %s at %i again only where it is certain", (text, from, over, now, found) => {
  const word = text.slice(from).split(" ")[0] ?? "";
  let state = seed(report(text));
  const change = written(state, { id: "word", edits: [replace("body", word, "X", from)] });
  state = step(state, { kind: "propose", change });
  state = type(type(state, over), now);
  const expected = now.slice(0, from) + "X" + now.slice(from + word.length);
  const result = projectChange(state, "word");
  expect(result.ok && result.value.report).toEqual(found && report(expected));
});

it.each([
  // One digit of a number, and one letter of a word.
  ["Costs are 170 now", "0", "5", 12, "Costs are 235 now", "Costs are 175 now"],
  ["The cat sat", "cat", "dog", 4, "The cats sat", "The dog sat"],
  // Both sides were rewritten too, and only the suggested words are replaced.
  ["A cat sat here", "cat", "dog", 2, "Today a big cats sat there", "Today a dog sat there"],
  // An insertion stays beside the word that is left.
  ["A cat sat", "", " big", 1, "A dog sat", "A big dog sat"],
  ["A cat sat", "", " down", 9, "A cat rested", null],
  ["A cat sat", "cat ", "", 2, "A cats sat", "A sat"],
  // Nothing is left of its sentence, and the end of the other one stays.
  ["Made 9 units. Ok.", "9", "8", 5, "Now 12. Ok.", "8. Ok."],
])("writes a suggestion for the changed text: %s", (text, before, after, from, typed, expected) => {
  const initial = seed(report(text));
  const change = written(initial, { id: "word", edits: [replace("body", before, after, from)] });
  const open = step(initial, { kind: "propose", change });
  const changed = type(open, typed);
  // Accepting as it is would mix both texts.
  expect(apply(changed, { kind: "accept", groupId: "word" }).ok).toBe(false);
  // It takes no choice when the change was sent after the author typed.
  const late = step(type(initial, typed), { kind: "propose", change });
  expect(apply(late, { kind: "accept", groupId: "word" }).ok).toBe(false);
  const rewritten = apply(changed, { kind: "retarget", groupId: "word" });
  expect(rewritten.ok).toBe(expected !== null);
  if (!rewritten.ok || expected === null) return;
  expect(step(rewritten.value, { kind: "accept", groupId: "word" }).draft).toEqual(
    report(expected),
  );
});
it("replaces a changed cell as a whole and says so when the place is gone", () => {
  const initial = seed(tally("170"));
  const change = written(initial, {
    id: "both",
    edits: [replace("gold", "170", "125"), replace("body", "Gold", "Blue")],
  });
  const open = step(initial, { kind: "propose", change });
  let state = step(open, { kind: "edit", report: tally("180") });
  state = step(state, { kind: "retarget", groupId: "both" });
  expect(findGroup(state, "both")?.edits[0]).toMatchObject({ before: "180", after: "125" });
  state = step(state, { kind: "accept", groupId: "both" });
  expect(contentAt(state.draft, "gold")?.text).toBe("125");
  const gone = step(open, { kind: "edit", report: { blocks: [paragraph("Blue leads")] } });
  expect(apply(gone, { kind: "retarget", groupId: "both" })).toMatchObject({
    ok: false,
    error: { message: "Nothing is left of the text this change was written for." },
  });
});
it("keeps a comment whose own words stay while the text on both sides changes", () => {
  const range = { id: "body", from: 4, to: 8 };
  const state = step(seed(report("The Gold team leads")), {
    kind: "comment",
    comment: { id: "c", text: "Why?", range },
  });
  const place = (text: string) => type(state, text).comments[0]?.range;
  expect(place("Our Gold crew leads")).toEqual(range);
  expect(place("Our gold crew leads")).toBeNull();
  expect(place("Our Golden crew leads")).toBeNull();
  expect(place("Our Gold and Gold crew leads")).toBeNull();
});

const column = (...values: string[]) =>
  numericColumn(
    {
      kind: "table",
      id: "t",
      rows: ["Heading", ...values].map((text, i) => ({
        id: "r" + i,
        cells: [{ id: "c" + i, text, marks: [] }],
      })),
    },
    0,
  );
it("tells a column of numbers from one of text", () => {
  expect(column("1,200", "", "−3.5 %", "12 kg", "€ 40", "1 200 000", "–", "+7", "20 km/h")).toBe(
    true,
  );
  expect(column(".5", "−,25", "[12]", "(1,200) €", "$(40)")).toBe(true);
  for (const text of ["2024-05-01", "12:30", "1.2.3", "A12", "n/a", "3 of 5", "+1 555 0100"])
    expect(column("12", text)).toBe(false);
  expect(column()).toBe(false);
  expect(column("", "–")).toBe(false);
});

it("makes an undone request again as one step, and refuses one whose words are gone", () => {
  const initial = seed(report("A cat sat"));
  const change = written(
    initial,
    { id: "animal", edits: [replace("body", "cat", "dog", 2)] },
    { id: "note", edits: [replace("note", "Note", "Source")], dependsOn: ["animal"] },
  );
  const groupId = ["animal", "note"];
  const done = step(initial, { kind: "apply", change });
  const undone = step(done, { kind: "undo", groupId });
  const again = step(undone, { kind: "redo", groupId });
  expect(again.draft).toEqual(done.draft);
  expect(again.changes[0]?.groups.map((g) => g.status)).toEqual(["accepted", "accepted"]);
  expect(step(again, { kind: "undo", groupId }).draft).toEqual(initial.draft);
  // One can be undone alone and stay out, so the other comes back as it stood, with a question about it.
  const alone = step(step(done, { kind: "undo", groupId: "animal" }), {
    kind: "undo",
    groupId: "note",
  });
  expect(conflicts(step(alone, { kind: "redo", groupId: "note" }))).toEqual(["note"]);
  expect(apply(again, { kind: "redo", groupId }).ok).toBe(false);
});

it("lets a change be undone again once the typing over its words is taken back", () => {
  const initial = seed(report("Made 60 units"));
  const change = written(initial, { id: "tally", edits: [replace("body", "60", "80", 5)] });
  const applied = step(initial, { kind: "apply", change });
  const inverse = findGroup(applied, "tally")?.inverse ?? [];
  const over = type(applied, "Made 99 units");
  const undo = { kind: "undo", groupId: "tally" } as const;
  expect(apply(type(over, "Made 80 units"), undo).ok).toBe(false);
  const returns = [{ groupId: "tally", inverse }];
  const back = step(over, { kind: "edit", report: applied.draft, returns });
  expect(step(back, undo).draft).toEqual(initial.draft);
  // Words that do not stand there are not guessed.
  const other = step(over, { kind: "edit", report: report("Made 88 units"), returns });
  expect(apply(other, undo).ok).toBe(false);
});

it("keeps the place of an undone change through a long history, and never writes over the author", () => {
  const initial = seed(report("Made 60 units"));
  const change = written(initial, { id: "tally", edits: [replace("body", "60", "80", 5)] });
  const [undo, redo] = (["undo", "redo"] as const).map((kind) => ({ kind, groupId: "tally" }));
  /** Longer than the history goes back. */
  const wait = (state: DocumentState, text: string) => {
    let next = state;
    for (let i = 0; i <= historyLimit; i++) next = type(next, text, i % 2 ? "Note" : "Notes: ");
    return type(next, text);
  };
  const applied = wait(step(initial, { kind: "apply", change }), "Made 80 units");
  const state = wait(step(applied, undo!), "We made 60 units");
  expect(step(state, redo!).draft).toEqual(report("We made 80 units"));
  const over = type(state, "We made 99 units");
  expect(apply(over, redo!).ok).toBe(false);
  expect(step(type(over, "We made 60 units"), redo!).draft).toEqual(report("We made 80 units"));
});

it("puts a removed and an added block back between the blocks of the author", () => {
  const [a, b] = [paragraph("A", "a"), paragraph("B", "b")];
  const [mine, added] = [paragraph("M", "m"), paragraph("N", "n")];
  const initial = seed({ blocks: [a, b] });
  const change = proposeEdit(initial, "answer", "Add", { blocks: [a, added, b] });
  const groupId = "answer-edit";
  let state = step(initial, { kind: "apply", change });
  state = step(state, { kind: "edit", report: { blocks: [a, added, mine, b] } });
  const undone = step(state, { kind: "undo", groupId });
  expect(undone.draft).toEqual({ blocks: [a, mine, b] });
  expect(step(undone, { kind: "redo", groupId }).draft).toEqual(state.draft);
});

const status = (state: DocumentState) => state.changes[0]?.groups.map((g) => g.status);
it("lets a suggestion wait again when its acceptance or its rejection is undone", () => {
  const initial = seed(report("A cat sat"));
  const change = written(
    initial,
    { id: "animal", edits: [replace("body", "cat", "dog", 2)] },
    { id: "note", edits: [replace("note", "Note", "Source")], dependsOn: ["animal"] },
  );
  const open = step(initial, { kind: "propose", change });
  const accepted = step(open, { kind: "accept", groupId: "animal" });
  const back = step(accepted, { kind: "undo", groupId: "animal" });
  expect(back.draft).toEqual(initial.draft);
  expect(status(back)).toEqual(["pending", "pending"]);
  // The one that needs it can follow, as if nothing had happened.
  const both = step(step(back, { kind: "accept", groupId: "animal" }), {
    kind: "accept",
    groupId: "note",
  });
  expect(both.draft).toEqual(report("A dog sat", "Source"));
  // Several come and go in one step.
  const groupId = ["animal", "note"];
  const none = step(both, { kind: "undo", groupId });
  expect(status(none)).toEqual(["pending", "pending"]);
  expect(step(none, { kind: "redo", groupId }).draft).toEqual(both.draft);

  const rejected = type(step(open, { kind: "reject", groupId: "animal" }), "So a cat sat");
  const waits = step(rejected, { kind: "undo", groupId: "animal" });
  expect(status(waits)).toEqual(["pending", "pending"]);
  expect(step(waits, { kind: "accept", groupId: "animal" }).draft).toEqual(report("So a dog sat"));
});

const suggest = (state: DocumentState, id: string, text: string) =>
  step(state, { kind: "suggest", id, title: id, report: report(text) });
it("keeps one open suggestion of the author when an earlier one is taken back", () => {
  const first = suggest(seed(report("A cat sat")), "first", "A dog sat");
  const done = suggest(
    step(first, { kind: "accept", groupId: "first-edit" }),
    "second",
    "A dog sat down",
  );
  const undone = step(done, { kind: "undo", groupId: "first-edit" });
  expect(undone.changes.map((c) => c.groups[0]?.status)).toEqual(["undone", "pending"]);
  const other = suggest(
    step(first, { kind: "reject", groupId: "first-edit" }),
    "second",
    "A cat sat down",
  );
  expect(apply(other, { kind: "undo", groupId: "first-edit" }).ok).toBe(false);
});

it("applies a suggestion to a text that changed since in one step, when asked to", () => {
  const initial = seed(report("Total 395"));
  const change = written(initial, { id: "total", edits: [replace("body", "395", "415", 6)] });
  const typed = type(step(initial, { kind: "propose", change }), "Total 410");
  expect(apply(typed, { kind: "accept", groupId: "total" }).ok).toBe(false);
  const done = step(typed, { kind: "accept", groupId: "total", retarget: true });
  expect(done.draft).toEqual(report("Total 415"));
  expect(step(done, { kind: "undo", groupId: "total" }).draft).toEqual(typed.draft);
});

it("names the request whose change a revision saved last", () => {
  let state = seed(report("A cat sat"));
  const ask = (id: string, before: string, after: string, at: number) => {
    const change = written(state, { id, edits: [replace("body", before, after, at)] });
    const own = { ...origin, itemId: id };
    state = step(state, { kind: "apply", change: { ...change, id: "by-" + id, origin: own } });
    return own;
  };
  ask("first", "cat", "dog", 2);
  const last = ask("second", "sat", "ran", 6);
  state = step(state, { kind: "save", revisionId: "two" });
  expect(state.revisions.at(-1)?.origins).toEqual([last]);
  state = step(type(state, "A dog ran off"), { kind: "save", revisionId: "three" });
  expect(state.revisions.at(-1)?.origins).toEqual([]);
});

/** A change that puts “after” in the place of “before”, given as “before>after”. */
const rewrite = (state: DocumentState, id: string, body: string) => {
  const [before = "", after = ""] = body.split(">");
  const at = state.draft.blocks[0];
  const from = at && "text" in at ? at.text.indexOf(before) : -1;
  const edits = [replace("body", before, after, from)];
  return { ...written(state, { id, edits }), id: "by-" + id };
};
const statusOf = (state: DocumentState, id: string) => findGroup(state, id)?.status;
it("keeps what the author wrote since the work began, also when the change was written for it", () => {
  const text = "Red 120, Blue 150, Gold 170. Fine";
  const initial = seed(report(text));
  const since = { generation: initial.generation, report: initial.draft };
  const put = (state: DocumentState, id: string, body: string) =>
    step(state, { kind: "apply", change: rewrite(state, id, body), since });

  // The author typed, and only then the assistant read the report.
  let state = type(initial, "Red 120, Blue 162, Gold 170. Fine. More of mine");
  state = put(state, "blue", "162>155");
  expect(statusOf(state, "blue")).toBe("pending");
  // An edit of other words in the same paragraph goes in, and so does a later one of the same words.
  state = put(state, "gold", "170>175");
  state = put(state, "again", "175>180");
  expect(state.draft).toEqual(report("Red 120, Blue 162, Gold 180. Fine. More of mine"));
  // Taking an edit back is a decision too, by Undo or by typing.
  const undone = put(step(state, { kind: "undo", groupId: "again" }), "third", "175>180");
  expect(statusOf(undone, "third")).toBe("pending");
  const first = put(initial, "gold", "170>175");
  for (const back of [step(first, { kind: "undo", groupId: "gold" }), type(first, text)])
    expect(statusOf(put(back, "third", "170>175"), "third")).toBe("pending");
  // So is a word that the author deleted.
  const shorter = type(initial, "Red 120, 150, Gold 170. Fine");
  expect(statusOf(put(shorter, "name", "120, 150>120, Blue 150"), "name")).toBe("pending");
  // Without a start the change counts from the text it was written for.
  const plain = type(initial, "Red 120, Blue 162, Gold 170. Fine");
  const now = step(plain, { kind: "apply", change: rewrite(plain, "blue", "162>155") });
  expect(statusOf(now, "blue")).toBe("accepted");
});
