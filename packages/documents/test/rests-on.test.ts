import { expect, it } from "vitest";
import {
  type ChangeSet,
  claimPlaces,
  claimValues,
  conflicts,
  contentAt,
  type DocumentCommand,
  type DocumentState,
  findGroup,
  projectChange,
  proposeEdit,
  type Report,
} from "../src/index.ts";
import { apply, step as next, paragraph, seed } from "./report.ts";

interface Figures {
  red: string;
  blue: string;
  total: string;
  lead: string;
  green?: string;
}
const start: Figures = { red: "120", blue: "150", total: "270", lead: "Blue led with 150." };
const row = (id: string, text: string) => ({ id: id + "-row", cells: [{ id, text, marks: [] }] });
function report({ red, blue, total, lead, green }: Figures): Report {
  return {
    blocks: [
      {
        kind: "table",
        id: "table",
        rows: [
          row("red", red),
          row("blue", blue),
          ...(green === undefined ? [] : [row("green", green)]),
          row("total", total),
        ],
      },
      paragraph(lead, "lead"),
      paragraph("Counted by hand.", "note"),
    ],
  };
}
function opened() {
  let state = seed(report(start));
  const run = (command: DocumentCommand) => {
    state = next(state, command);
  };
  return {
    run,
    read: () => state,
    refused: (command: DocumentCommand) => {
      const result = apply(state, command);
      return result.ok ? undefined : result.error.kind;
    },
    type: (figures: Partial<Figures>) =>
      run({ kind: "edit", report: report({ ...start, ...figures }) }),
    /** Undo or Redo of typing. */
    back: (figures: Partial<Figures>) =>
      run({ kind: "edit", report: report({ ...start, ...figures }), returns: [] }),
    named: () => claimValues(state, conflicts(state)),
  };
}
/** A given figure with the total that follows from it, and the sentence that follows from both. */
function correction(
  state: DocumentState,
  id: string,
  given: "red" | "blue",
  figures: Figures,
): ChangeSet {
  const { lead } = figures;
  const now = contentAt(state.draft, "lead")?.text ?? "";
  const change = proposeEdit(state, id, "Figures", report({ ...figures, lead: now }), [
    "table",
    given,
  ]);
  const only = (r: Report): Report => ({
    blocks: r.blocks.map((b) => (b.id === "lead" ? paragraph(lead, "lead") : b)),
  });
  const sentence = proposeEdit(state, id + "-lead", "Leader", only(state.draft), ["table"])
    .groups[0];
  if (sentence?.edits.length) change.groups.push({ ...sentence, dependsOn: [id + "-edit"] });
  return change;
}
const blue: Figures = { ...start, blue: "165", total: "285", lead: "Blue led with 165." };
const ids = ["blue-edit", "blue-lead-edit"];
const [figures = "", leader = ""] = ids;

it("refuses a suggestion after another row changed, and uses it anyway with an open question", () => {
  const { run, read, refused, type } = opened();
  run({ kind: "propose", change: correction(read(), "blue", "blue", blue) });
  type({ red: "180" });
  expect(refused({ kind: "accept", groupId: figures })).toBe("conflict");
  // An empty row says nothing yet, and a word elsewhere has nothing to do with it.
  type({ green: "" });
  expect(refused({ kind: "accept", groupId: figures })).toBeUndefined();
  type({ green: "95" });
  expect(refused({ kind: "accept", groupId: figures })).toBe("conflict");

  type({ red: "180" });
  run({ kind: "accept", groupId: figures, retarget: true });
  expect(contentAt(read().draft, "total")?.text).toBe("285");
  expect(conflicts(read())).toContain(figures);
  run({ kind: "accept", groupId: leader, retarget: true });
  expect(conflicts(read())).toEqual(ids);
  run({ kind: "confirm", groupIds: ids });
  expect(conflicts(read())).toEqual([]);
  type({ ...blue, red: "181" });
  expect(conflicts(read())).toEqual(ids);
});

it("reads a sentence that waits for its figures as if they were in already", () => {
  const { run, read, type } = opened();
  run({ kind: "propose", change: correction(read(), "blue", "blue", blue) });
  expect(projectChange(read(), leader).ok).toBe(true);
  type({ red: "180" });
  expect(projectChange(read(), leader).ok).toBe(false);
});

it("accepts what was written together, one by one, and asks once a figure is typed over", () => {
  const { run, read, type } = opened();
  run({ kind: "propose", change: correction(read(), "blue", "blue", blue) });
  run({ kind: "accept", groupId: figures });
  run({ kind: "accept", groupId: leader });
  expect(read().draft).toEqual(report(blue));
  expect(conflicts(read())).toEqual([]);
  for (const typed of [{ red: "121" }, { blue: "166" }, { green: "5" }]) {
    type({ ...blue, ...typed });
    expect(conflicts(read())).toEqual(ids);
  }
  // A number in a cell answers. Whatever is typed in a sentence does not.
  type({ ...blue, red: "121", total: "286", lead: "Blue led." });
  expect(conflicts(read())).toEqual([leader]);
  run({ kind: "confirm", groupIds: [leader] });
  expect(conflicts(read())).toEqual([]);
});

it("follows a total and a sentence that the author wrote anew", () => {
  const { run, read, type, named } = opened();
  run({ kind: "apply", change: correction(read(), "blue", "blue", blue) });
  const own: Figures = { ...blue, red: "130", total: "295", lead: "We led with 165 out of 295." };
  type({ ...blue, red: "130" });
  type({ ...own });
  expect(named()).toEqual([own.lead]);
  run({ kind: "confirm", groupIds: [leader] });
  expect(named()).toEqual([]);
  type({ ...own, red: "140" });
  expect(named()).toEqual(["295", own.lead]);
  // Other words are no new number. A new number in a cell was written for the figures of that moment.
  type({ ...own, red: "140", total: "295 units", lead: "So we led with 165 out of 295." });
  expect(named()).toEqual(["295 units", "So we led with 165 out of 295."]);
  type({ ...own, red: "140", total: "305" });
  expect(named()).toEqual([own.lead]);
  type({ ...own, red: "120", total: "305" });
  expect(named()).toEqual(["305", own.lead]);
});

it("follows a cell through every step of typing and while it is empty", () => {
  const { run, read, type, named } = opened();
  run({ kind: "apply", change: correction(read(), "blue", "blue", blue) });
  const now = { ...blue, red: "130", lead: "Nobody led." };
  type(now);
  expect(named()).toEqual(["285", "Nobody led."]);
  run({ kind: "confirm", groupIds: [leader] });
  type({ ...now, total: "28" });
  type({ ...now, total: "285" });
  // A slip that was corrected is no new number.
  expect(named()).toEqual(["285"]);
  for (const total of ["", "2", "29", "295"]) {
    type({ ...now, total });
    expect(named()).toEqual(total ? [] : [""]);
  }
  type({ ...now, total: "295", red: "150" });
  expect(named()).toEqual(["295", "Nobody led."]);
  type({ ...now, total: "", red: "150" });
  expect(named()).toEqual(["", "Nobody led."]);
});

it("follows a sentence through its paragraph, a split and a deletion", () => {
  const { run, read, type, named } = opened();
  run({ kind: "apply", change: correction(read(), "blue", "blue", blue) });
  type({ ...blue, lead: "We met. Blue led with 165. Thanks." });
  type({ ...blue, lead: "We met. Blue led with 1. Thanks." });
  type({ ...blue, lead: "We met. Blue led with 170. Thanks." });
  type({ ...blue, red: "130", total: "0", lead: "We met. Blue led with 170. Thanks." });
  expect(named()).toEqual(["Blue led with 170."]);
  // Somebody else may split the paragraph around it.
  const split = report({ ...blue, red: "130", total: "0", lead: "We met." });
  split.blocks.push(paragraph("Blue led with 170. Thanks.", "second"));
  run({ kind: "edit", report: split });
  expect(named()).toEqual(["Blue led with 170."]);
  type({ ...blue, red: "130", total: "0", lead: "We met." });
  type({ ...blue, red: "130", total: "0", lead: "We met. Red led with 170." });
  expect(named()).toEqual([]);
  // The same words are the same place.
  type({ ...blue, red: "130", total: "0", lead: "We met. Blue led with 170." });
  expect(named()).toEqual(["Blue led with 170."]);
});

it("keeps the place of an emptied line for what is written there next", () => {
  const { run, read, type, named } = opened();
  const two = { ...blue, lead: "Blue led with 165. Keep 215." };
  run({ kind: "apply", change: correction(read(), "blue", "blue", two) });
  // Letter by letter, with a write for each.
  for (let n = two.lead.length; n >= 0; n--) type({ ...blue, lead: two.lead.slice(0, n) });
  for (const lead of ["B", "Blue made 1", "Blue made 165."]) type({ ...blue, lead });
  expect(named()).toEqual([]);
  const red = { ...blue, red: "130", total: "295" };
  type({ ...red, lead: "Blue made 165." });
  expect(named()).toEqual(["Blue made 165."]);
  // The second sentence is not lost either.
  type({ ...red, lead: "Blue made 165. Keep 215." });
  expect(named()).toEqual(["Blue made 165.", "Keep 215."]);
});

it("follows a sentence that is cut and pasted elsewhere later", () => {
  const { run, read, type, named } = opened();
  run({ kind: "apply", change: correction(read(), "blue", "blue", blue) });
  const red = { ...blue, red: "130", total: "295" };
  const moved = (text: string, id: string, lead: string) => {
    const now = report({ ...red, lead });
    now.blocks = [...now.blocks.filter((block) => block.id !== id), paragraph(text, id)];
    run({ kind: "edit", report: now });
    return named();
  };
  type({ ...blue, lead: "" });
  type({ ...red, lead: "" });
  expect(moved(blue.lead, "new", "")).toEqual([blue.lead]);
  // Into a paragraph that has other words, without a space between them, and home again.
  type({ ...red, lead: "" });
  expect(moved("Counted by hand." + blue.lead, "note", "")).toHaveLength(1);
  type({ ...red, lead: "Nobody led." });
  type({ ...red, lead: "Nobody led. " + blue.lead });
  expect(named()).toEqual([blue.lead]);
});

it("follows the copy of a sentence once the first one is deleted", () => {
  const { run, read, named } = opened();
  run({ kind: "apply", change: correction(read(), "blue", "blue", blue) });
  const write = (red: string, lead: string, note: string) => {
    const now = report({ ...blue, red, lead });
    now.blocks = now.blocks.map((block) => (block.id === "note" ? paragraph(note, "note") : block));
    run({ kind: "edit", report: now });
    return named();
  };
  write("120", "We met. " + blue.lead, "Counted by hand. " + blue.lead);
  expect(write("120", "We met.", "Counted by hand. " + blue.lead)).toEqual([]);
  expect(write("130", "We met.", "Counted by hand. " + blue.lead)).toEqual(["285", blue.lead]);
  // One that only begins like it is another sentence.
  write("120", "We met.", "Counted by hand.");
  expect(write("130", blue.lead + " Then " + blue.lead, "Counted by hand.")).toEqual([
    "285",
    blue.lead,
  ]);
  // The first of two sentences keeps the line also when the other one went elsewhere.
  const two = { ...blue, lead: "Red had 120. Blue had 165." };
  run({ kind: "apply", change: proposeEdit(read(), "two", "Two", report(two), ["table", "red"]) });
  write("120", "", "Counted by hand.");
  write("120", "", "Blue had 165.");
  write("120", "Red made 120.", "Blue had 165.");
  expect(write("130", "Red made 120.", "Blue had 165.")).toEqual([
    "285",
    "Red made 120.",
    "Blue had 165.",
  ]);
});

type Lines = [id: string, text: string][];
/** Lines below a table. A change wrote some sentences in them, and a figure behind these reads otherwise since. */
function outdated(own: Lines, written: Lines) {
  const { run, read, named } = opened();
  const doc = (lines: Lines, red = "130"): Report => ({
    blocks: [
      ...report({ ...start, red }).blocks.slice(0, 1),
      ...lines.map(([id, text]) => paragraph(text, id)),
    ],
  });
  run({ kind: "edit", report: doc(own, "120") });
  run({ kind: "apply", change: proposeEdit(read(), "led", "Led", doc(written, "120"), ["table"]) });
  const type = (lines: Lines, more = {}) => {
    run({ kind: "edit", report: doc(lines), ...more });
    return named();
  };
  return { run, read, named, doc, type, back: (lines: Lines) => type(lines, { returns: [] }) };
}
/** What stands there while somebody types a text letter by letter. */
const letters = (text: string) => Array.from(text, (_, i) => text.slice(0, i + 1));

const between = (text: string): Lines => [["a", `We met 12 guests. ${text} Thanks to 9 of them.`]];

it("gives the spot of a deleted sentence to the next new one there", () => {
  const { type, back } = outdated(
    [["a", "We met 12 guests. Thanks to 9 of them."]],
    between("Blue led with 150."),
  );
  for (const left of letters("Blue led with 150.").toReversed()) type(between(left));
  // The sentences around the spot stay what they are, also when somebody edits them.
  for (const around of [
    "We met 14 guests.  Thanks to 9 of them.",
    "We met 14 guests now.  Thanks to all 8.",
  ])
    expect(type([["a", around]])).toEqual([]);
  expect(type(between(""))).toEqual([]);
  const own = "Blue was ahead with 150.";
  for (const typed of letters(own)) type(between(typed));
  expect(type(between(own))).toEqual([own]);
  // A new number there answers nothing either, and Undo brings the place back together with the text.
  type(between(""));
  expect(type(between("Blue was ahead with 165."))).toEqual(["Blue was ahead with 165."]);
  expect(back(between(own))).toEqual([own]);
});

it("finds the spot where the text above and below meet once the line went too", () => {
  const above: Lines = [["a", "We met 12 guests."]];
  const below: Lines = [["b", "Thanks to all 9."]];
  const own = "Blue was ahead with 150.";
  const first: Lines = [...above, ["led", "Blue led with 150."], ...below];
  const { type, back } = outdated([...above, ...below], first);
  type([...above, ...below]);
  expect(type([...above, ...below, ["end", "Red had 7."]])).toEqual([]);
  for (const typed of ["", ...letters(own)]) type([...above, ["new", typed], ...below]);
  expect(type([...above, ["new", own], ...below])).toEqual([own]);
  // Its own words still win, wherever they come back.
  expect(type([...above, ["new", own], ...below, ["end", "Blue led with 150."]])).toEqual([
    "Blue led with 150.",
  ]);
  type(first);
  // The delete key was held past the start of the line, and Undo brings everything back.
  type([...above, ["led", "Bl"], ...below]);
  type([["a", "We met 12"], ...below]);
  back([["a", "We met 12 gue"], ...below]);
  back([...above, ["led", "Blue led"], ...below]);
  expect(back(first)).toEqual(["Blue led with 150."]);
});

it.each([
  [
    "held the delete key into the next one and wrote that again too",
    ["Blue 15", "", "anks to 9 of them.", "Blue had 150. Th", "Blue had 150. Thanks to 9 of them."],
    "Blue had 150.",
  ],
  ["deleted the next one with it", ["", "Blue h", "Blue had 150."], "Blue had 150."],
  [
    "wrote the new one first",
    [
      "Blue led with 150. Blue h Thanks to 9 of them.",
      "Blue led with 150. Blue had 150. Thanks to 9 of them.",
      "Blue led w Blue had 150. Thanks to 9 of them.",
      "Blue had 150. Thanks to 9 of them.",
    ],
    "Blue had 150.",
  ],
  [
    "made two of it",
    [
      "Blue led with 150 and Red was slow. Thanks to 9 of them.",
      "Blue led with 150. Red was slow. Thanks to 9 of them.",
    ],
    "Blue led with 150. Red was slow.",
  ],
  [
    "slipped inside its figure",
    ["Blue led with 15. 0. Thanks to 9 of them.", "Blue led with 150. Thanks to 9 of them."],
    "Blue led with 150.",
  ],
] as const)("keeps a sentence for somebody who %s", (_, steps, own) => {
  const { type } = outdated(
    [["a", "We met. Thanks to 9 of them."]],
    [["a", "We met. Blue led with 150. Thanks to 9 of them."]],
  );
  for (const text of steps) type([["a", "We met. " + text]]);
  expect(type([["a", "We met. " + steps.at(-1)]])).toEqual([own]);
});

it("keeps a sentence for somebody who pressed Enter first, and through Undo", () => {
  const first: Lines = [["a", "Blue led with 150."]];
  const { type, back } = outdated([["a", ""]], first);
  type([
    ["a", "Blue led with 150."],
    ["b", ""],
  ]);
  type([
    ["a", ""],
    ["b", ""],
  ]);
  type([["b", ""]]);
  expect(type([["b", "Blue had 150."]])).toEqual(["Blue had 150."]);
  back([["b", ""]]);
  back([
    ["a", ""],
    ["b", ""],
  ]);
  expect(
    back([
      ["a", "Blue led with 150."],
      ["b", ""],
    ]),
  ).toEqual(["Blue led with 150."]);
  expect(back(first)).toEqual(["Blue led with 150."]);
});

it("parts a sentence without a number from the one in front of it that Undo brings back", () => {
  const own = "We had 12 guests today.";
  const { run, named, doc, back } = outdated([["a", own]], [["a", own + " Blue led."]]);
  const steps = ["", ...letters(own)];
  for (const text of steps.toReversed())
    run({ kind: "edit", report: doc([["a", text + " Blue led."]]) });
  for (const text of steps) back([["a", text + " Blue led."]]);
  run({ kind: "edit", report: doc([["a", own + " Blue led."]], "110") });
  expect(named()).toEqual([]);
});

it("counts what an assistant writes in the spot as the new sentence there", () => {
  const { run, read, named, doc, type } = outdated(
    [["a", "We met. Thanks."]],
    [["a", "We met. Blue led with 150. Thanks."]],
  );
  type([["a", "We met.  Thanks."]]);
  const other = doc([["a", "We met. Blue had 140. Thanks."]]);
  run({ kind: "apply", change: proposeEdit(read(), "other", "Blue", other, ["table"]) });
  const more: Lines = [["a", "We met. Blue had 140. We saw 8 cars. Thanks."]];
  expect(type(more)).toEqual([]);
  // The sentence beside it is one that nobody followed.
  run({ kind: "edit", report: doc(more, "110") });
  expect(named()).toEqual(["Blue had 140."]);
});

it("gives a spot where several sentences are gone to all new ones there", () => {
  const { type } = outdated(
    [["a", "We met."]],
    [["a", "We met. Blue led with 150. Red made 120."]],
  );
  const line = (text: string) => type([["a", "We met." + text]]);
  line("");
  expect(line(" Blue had 150.")).toEqual(["Blue had 150."]);
  // Nobody can tell which one stands for which, so they are one place.
  for (const text of ["Blue had 150. Red had 120.", "Blue had 150. Red had 120. We had 8 guests."])
    expect(line(" " + text)).toEqual([text]);
});

it("leaves the emptied line to its place when a later change writes there and is undone", () => {
  const { run, read, type, named } = opened();
  run({ kind: "apply", change: correction(read(), "blue", "blue", blue) });
  const later = () => {
    type({ ...blue, lead: "" });
    const change = proposeEdit(
      read(),
      "later" + read().generation,
      "Later",
      report({ ...blue, lead: "Red had 120." }),
      ["table"],
    );
    run({ kind: "apply", change });
    run({ kind: "undo", groupId: change.id + "-edit" });
  };
  later();
  type({ ...blue, lead: "Blue made 165." });
  type({ ...blue, red: "130", lead: "Blue made 165." });
  expect(named()).toEqual(["285", "Blue made 165."]);
  type(blue);
  later();
  type({ ...blue, lead: "We met." });
  type({ ...blue, red: "130", lead: "We met. Blue made 165." });
  expect(named()).toEqual(["285", "We met. Blue made 165."]);
});

it("does not take a sentence for its own that only stands beside what a change writes", () => {
  const { run, read, type, named } = opened();
  type({ lead: "Blue led with 150. We had 12 guests. Red made 120." });
  const lead = "Blue led with 165. We had 12 guests. Red had 120.";
  run({
    kind: "apply",
    change: proposeEdit(read(), "blue", "Blue", report({ ...blue, lead }), ["table", "blue"]),
  });
  type({ ...blue, red: "130", lead });
  expect(named()).toEqual(["285", "Blue led with 165.", "Red had 120."]);
  // Its own places are still two when the change after it is undone, and a sentence that moves into an emptied line
  // was not written there.
  const other = { ...blue, red: "130", lead: "Now 170. We had 12 guests. Then 130." };
  run({ kind: "apply", change: proposeEdit(read(), "other", "Other", report(other), ["table"]) });
  run({ kind: "undo", groupId: "other-edit" });
  expect(named()).toEqual(["285", "Blue led with 165.", "Red had 120."]);
  type({ ...blue, red: "130", lead: "" });
  const joined = report({ ...blue, red: "130", lead: "Counted by 7 people." });
  joined.blocks = joined.blocks.filter(({ id }) => id !== "note");
  const before = report({ ...blue, red: "130", lead: "" });
  before.blocks = before.blocks.map((block) =>
    block.id === "note" ? paragraph("Counted by 7 people.", "note") : block,
  );
  run({ kind: "edit", report: before });
  run({ kind: "edit", report: joined });
  type({ ...blue, red: "140", lead: "Counted by 7 people." });
  expect(named()).toEqual(["285"]);
});

it("does not count a total that follows from the rows among the numbers behind a sentence", () => {
  const { run, read, type, named } = opened();
  run({ kind: "apply", change: correction(read(), "blue", "blue", blue) });
  const now = { ...blue, red: "180", lead: "Red was in front with 180." };
  type(now);
  expect(named()).toEqual(["285", now.lead]);
  run({ kind: "confirm", groupIds: [leader] });
  type({ ...now, total: "345" });
  expect(named()).toEqual([]);
  // The same holds for a later change, and one that names the total rests on it.
  const own = (id: string, lead: string, restsOn: string[]) => {
    const change = proposeEdit(
      read(),
      id,
      "Leader",
      report({ ...now, total: "345", lead }),
      restsOn,
    );
    run({ kind: "apply", change });
  };
  own("later", "Red made 180.", ["table"]);
  type({ ...now, total: "350", lead: "Red made 180." });
  expect(named()).toEqual([]);
  type({ ...now, total: "345", lead: "Red made 180." });
  own("share", "Red made 180 of 345.", ["table", "total"]);
  type({ ...now, total: "350", lead: "Red made 180 of 345." });
  expect(named()).toEqual(["Red made 180 of 345."]);
});

it("brings a text back together with the figures it was written for", () => {
  const { run, read, type, back, named } = opened();
  run({ kind: "apply", change: correction(read(), "blue", "blue", blue) });
  const first = { ...blue, red: "130", total: "295", lead: "Blue led with 165 of 295." };
  type(first);
  run({ kind: "confirm", groupIds: [leader] });
  run({ kind: "save", revisionId: "fits" });
  const second = { ...first, red: "140" };
  type(second);
  run({ kind: "save", revisionId: "asks" });
  type({ ...second, total: "305", lead: "" });
  back(second);
  expect(named()).toEqual(["295", first.lead]);
  back({ ...second, total: "305", lead: "" });
  expect(named()).toEqual([]);
  back(second);
  back(first);
  expect(named()).toEqual([]);
  for (const [revisionId, places] of [
    ["asks", ["295", first.lead]],
    ["fits", []],
  ] as const) {
    run({ kind: "restore", revisionId, replaceDraft: true, recoveryRevisionId: "b-" + revisionId });
    expect(named()).toEqual(places);
  }
  type(second);
  expect(named()).toEqual(["295", first.lead]);
});

it("judges a place as before once the later change that wrote it is undone", () => {
  const { run, read, type, named } = opened();
  run({ kind: "apply", change: correction(read(), "blue", "blue", blue) });
  type({ ...blue, red: "130", total: "295" });
  run({
    kind: "apply",
    change: correction(read(), "red", "red", { ...blue, red: "150", total: "315" }),
  });
  type({ ...blue, red: "150", total: "315", green: "5", lead: "" });
  expect(conflicts(read())).toEqual(["red-edit"]);
  type({ ...blue, red: "150", total: "315", lead: "" });
  run({ kind: "undo", groupId: "red-edit" });
  expect(named()).toEqual([]);
  type({ ...blue, red: "131", total: "295", lead: "" });
  expect(conflicts(read())).toEqual([figures]);
  // A suggestion that does not say what it rests on wrote the place like anybody else.
  const own = report({ ...blue, red: "131", total: "296", lead: "" });
  run({ kind: "suggest", id: "own", title: "Total", report: own });
  run({ kind: "accept", groupId: "own-edit" });
  expect(named()).toEqual([]);
  type({ ...blue, red: "132", total: "296", lead: "" });
  expect(named()).toEqual(["296"]);
});

it("confirms single places by their readings", () => {
  const { run, read, refused, type, named } = opened();
  const change = proposeEdit(read(), "draft", "Draft", report(blue), ["table", "blue"]);
  run({ kind: "apply", change });
  type({ ...blue, red: "180" });
  const groupIds = conflicts(read());
  const [total, lead] = claimPlaces(read(), groupIds);
  if (!total || !lead) throw new Error("Missing place");
  run({ kind: "confirm", groupIds, readings: lead.readings });
  expect(named()).toEqual(["285"]);
  type({ ...blue, red: "181" });
  expect(named()).toEqual(["285", blue.lead]);
  // What was read is not there any more.
  expect(refused({ kind: "confirm", groupIds, readings: lead.readings })).toBe("conflict");
  run({ kind: "confirm", groupIds });
  expect(named()).toEqual([]);
});

it("tells a sentence from its neighbours, also from one with the same words", () => {
  const { run, read, type, named } = opened();
  run({ kind: "apply", change: correction(read(), "blue", "blue", blue) });
  const now = { ...blue, red: "130", total: "295" };
  const own = "Blue led with 9 others.";
  // The sentence that stays is the one that is followed, and one that is gone leaves nothing on the next.
  type({ ...now, lead: `${blue.lead} ${own}` });
  expect(named()).toEqual([blue.lead]);
  type({ ...now, lead: `${blue.lead} ${blue.lead}` });
  expect(named()).toEqual([blue.lead, blue.lead]);
  type(now);
  expect(named()).toEqual([blue.lead]);
  type({ ...now, lead: `${blue.lead} ${own}` });
  type({ ...now, lead: own });
  const later = "Blue led with 8 others.";
  type({ ...now, lead: later });
  type({ ...now, red: "140", total: "305", lead: later });
  expect(named()).toEqual([]);
});

it("follows a copy independently while both sentences stand", () => {
  const first: Lines = [["a", blue.lead]];
  const { type, run, read, named } = outdated([["a", ""]], first);
  const both: Lines = [...first, ["b", "We met. " + blue.lead]];
  expect(type(both)).toEqual([blue.lead, blue.lead]);
  const [original, copy] = claimPlaces(read(), conflicts(read()));
  if (!original || !copy) throw new Error("Missing place");
  expect(copy.readings).not.toEqual(original.readings);
  run({ kind: "confirm", groupIds: original.groupIds, readings: original.readings });
  expect(named()).toEqual([blue.lead]);
  expect(type(both.toReversed())).toEqual([blue.lead]);
  expect(claimPlaces(read(), conflicts(read()))[0]?.range.id).toBe("b");
  expect(type([...first, ["b", "We met. Blue made 6."]])).toEqual(["Blue made 6."]);
  expect(type([["b", "We met. Blue made 6."]])).toEqual(["Blue made 6."]);
});

it("takes a line break inside a sentence for no new number", () => {
  const { run, read, type, named } = opened();
  const text = "We made 165 out of 285.";
  run({ kind: "apply", change: correction(read(), "blue", "blue", { ...blue, lead: text }) });
  const now = { ...blue, red: "130", total: "295", lead: text };
  type(now);
  expect(named()).toEqual([text]);
  const split = report({ ...now, lead: "We made 165" });
  split.blocks.push(paragraph("out of 285.", "second"));
  run({ kind: "edit", report: split });
  expect(named()).toEqual([text]);
  type(now);
  expect(named()).toEqual([text]);
});

it("gives a place to the change that went into the draft last", () => {
  const { run, read, type, named } = opened();
  run({ kind: "apply", change: correction(read(), "blue", "blue", blue) });
  run({ kind: "undo", groupId: ids });
  const other = proposeEdit(read(), "other", "Total", report({ ...start, total: "1" }), ["table"]);
  run({ kind: "apply", change: other });
  type({});
  run({ kind: "redo", groupId: ids });
  // The total was made for exactly these figures.
  expect(named()).toEqual([]);
});

it("remembers an answer when a suggestion is undone and used once more", () => {
  const { run, read, type, named } = opened();
  run({ kind: "propose", change: correction(read(), "blue", "blue", blue) });
  type({ red: "180" });
  run({ kind: "accept", groupId: figures, retarget: true });
  expect(named()).toEqual(["285"]);
  run({ kind: "confirm", groupIds: [figures] });
  run({ kind: "undo", groupId: figures });
  run({ kind: "accept", groupId: figures, retarget: true });
  expect(named()).toEqual([]);
});

it("makes a change again only while the figures read as they did", () => {
  const { run, read, refused, type } = opened();
  run({ kind: "apply", change: correction(read(), "blue", "blue", blue) });
  run({ kind: "undo", groupId: ids });
  run({ kind: "redo", groupId: ids });
  expect(read().draft).toEqual(report(blue));
  run({ kind: "undo", groupId: ids });
  type({ red: "180" });
  expect(refused({ kind: "redo", groupId: ids })).toBe("conflict");
  type({});
  expect(refused({ kind: "redo", groupId: ids })).toBeUndefined();
  // Undone with an open question, it comes back with it.
  run({ kind: "redo", groupId: ids });
  type({ ...blue, red: "180" });
  run({ kind: "undo", groupId: ids });
  run({ kind: "redo", groupId: ids });
  expect(conflicts(read())).toEqual(ids);
});

it("leaves no question behind when a later change works with the same table", () => {
  const { run, read } = opened();
  run({ kind: "apply", change: correction(read(), "blue", "blue", blue) });
  const red: Figures = { ...blue, red: "200", total: "365", lead: "Red led with 200." };
  run({ kind: "apply", change: correction(read(), "red", "red", red) });
  expect(conflicts(read())).toEqual([]);
  const later = ["red-edit", "red-lead-edit"];
  run({ kind: "undo", groupId: later });
  expect(conflicts(read())).toEqual([]);
  run({ kind: "redo", groupId: later });
  expect(read().draft).toEqual(report(red));
  expect(conflicts(read())).toEqual([]);
});

it("remembers each answer, so that undo brings back no question that was answered", () => {
  const { run, read } = opened();
  run({ kind: "apply", change: correction(read(), "blue", "blue", blue) });
  const redTo = (id: string, red: string, total: string) => {
    run({ kind: "apply", change: correction(read(), id, "red", { ...blue, red, total }) });
    expect(conflicts(read())).toEqual([leader]);
    run({ kind: "confirm", groupIds: [leader] });
  };
  redTo("one", "125", "290");
  redTo("two", "130", "295");
  run({ kind: "undo", groupId: "two-edit" });
  expect(conflicts(read())).toEqual([]);
  run({ kind: "undo", groupId: "one-edit" });
  run({ kind: "redo", groupId: "one-edit" });
  expect(conflicts(read())).toEqual([]);
});

it("keeps the record through a revision and a restore, and takes none from a proposal", () => {
  const { run, read, refused, type } = opened();
  const change = correction(read(), "blue", "blue", blue);
  const [first] = change.groups;
  if (!first) throw new Error("Missing change");
  const forged = { ...change, groups: [{ ...first, basis: [{ id: "red", text: "120" }] }] };
  expect(refused({ kind: "propose", change: forged })).toBe("invalid");
  const unknown = { ...change, groups: [{ ...first, restsOn: ["elsewhere"] }] };
  expect(refused({ kind: "propose", change: unknown })).toBe("invalid");

  run({ kind: "apply", change });
  const { basis } = findGroup(read(), figures) ?? {};
  expect(basis).toEqual([
    { id: "blue", text: "165" },
    { id: "red", text: "120" },
  ]);
  run({ kind: "save", revisionId: "saved" });
  type({ ...blue, red: "180" });
  run({ kind: "restore", revisionId: "saved", replaceDraft: true, recoveryRevisionId: "kept" });
  expect(findGroup(read(), figures)?.basis).toEqual(basis);
  expect(conflicts(read())).toEqual([]);
  type({ ...blue, red: "180" });
  expect(conflicts(read())).toEqual(ids);
});

it("names each place that stands as a change wrote it, once and in reading order", () => {
  const { run, read, type } = opened();
  run({ kind: "apply", change: correction(read(), "blue", "blue", blue) });
  const red: Figures = { ...blue, red: "130", total: "295" };
  run({ kind: "apply", change: correction(read(), "red", "red", red) });
  // The later change wrote the total too. The sentence is still from the first one.
  expect(conflicts(read())).toEqual([leader]);
  type({ ...red, green: "5" });
  const all = [leader, figures, "red-edit"];
  expect(conflicts(read())).toEqual([leader, "red-edit"]);
  expect(claimValues(read(), all)).toEqual(["295", "Blue led with 165."]);
  // Typing the number that stood there says nothing new.
  type({ ...red, green: "5", total: "" });
  expect(claimValues(read(), all)).toEqual(["", "Blue led with 165."]);
  type({ ...red, green: "5" });
  expect(claimValues(read(), all)).toEqual(["295", "Blue led with 165."]);
  // One place that somebody answered does not speak for the others.
  type({ ...red, green: "5", lead: "Nobody led." });
  expect(claimValues(read(), all)).toEqual(["295", "Nobody led."]);
  run({ kind: "confirm", groupIds: [leader] });
  expect(claimValues(read(), all)).toEqual(["295"]);
});

it("lets a change of words alone bring no question, before and after an answer", () => {
  const { run, read, type } = opened();
  run({ kind: "apply", change: correction(read(), "blue", "blue", blue) });
  type({ ...blue, lead: "Blue clearly led with 165." });
  expect(conflicts(read())).toEqual([]);
  type({ ...blue, red: "180" });
  run({ kind: "save", revisionId: "asking" });
  run({ kind: "confirm", groupIds: ids });
  type({ ...blue, red: "180", lead: "Blue still led with 165." });
  expect(conflicts(read())).toEqual([]);
  run({ kind: "save", revisionId: "answered" });
  // What is restored has the questions that it had.
  const back = (revisionId: string, recoveryRevisionId: string) =>
    run({ kind: "restore", revisionId, replaceDraft: true, recoveryRevisionId });
  back("asking", "kept");
  expect(conflicts(read())).toEqual(ids);
  back("answered", "kept-too");
  expect(conflicts(read())).toEqual([]);
});

it("asks for what a change rests on, and not for what it only follows", () => {
  const { run, read, type } = opened();
  const change = correction(read(), "blue", "blue", blue);
  change.groups = change.groups.map((g) => (g.id === leader ? { ...g, restsOn: ["blue"] } : g));
  run({ kind: "apply", change });
  type({ ...blue, red: "180" });
  expect(conflicts(read())).toEqual([figures]);
  type({ ...blue, blue: "170" });
  expect(conflicts(read())).toEqual(ids);
});

it("counts each sentence of a paragraph by itself", () => {
  const { run, read, type } = opened();
  const [lead, reserve] = ["Blue led with 150.", "Keep 230 in reserve."];
  type({ lead: "" });
  const whole = report({ ...start, lead: lead + " " + reserve });
  // Also in a change that adds a paragraph, which holds the text of the whole report.
  whole.blocks.push(paragraph("The plan is 500, so 54% are used.", "share"));
  run({ kind: "apply", change: proposeEdit(read(), "draft", "Draft", whole, ["table"]) });
  const write = (words: string, red = "180") => {
    const now = structuredClone(whole);
    const [cell, text] = [contentAt(now, "red"), contentAt(now, "lead")];
    if (!cell || !text) throw Error("Missing place");
    [cell.text, text.text] = [red, words];
    run({ kind: "edit", report: now });
    return claimValues(read(), conflicts(read()));
  };
  const share = "The plan is 500, so 54% are used.";
  expect(write(`${lead} ${reserve}`)).toEqual([lead, reserve, share]);
  expect(write(`${lead} ${reserve} Well done.`)).toEqual([lead, reserve, share]);
  const red = "Red led with 180.";
  expect(write(`${red} ${reserve} Well done.`)).toEqual([red, reserve, share]);
  const [first] = claimPlaces(read(), conflicts(read()));
  run({ kind: "confirm", groupIds: ["draft-edit"], readings: first?.readings ?? [] });
  expect(write(`${red} ${reserve} Well done.`)).toEqual([reserve, share]);
  expect(write(`${red} ${reserve} Well done.`, "120")).toEqual([red]);
});

it("leaves a sentence to the change that worked it out last, also when only a word differs", () => {
  const { run, read, type } = opened();
  run({ kind: "apply", change: correction(read(), "blue", "blue", blue) });
  const red: Figures = { ...blue, red: "165", total: "330", lead: "Both led with 165." };
  run({ kind: "apply", change: correction(read(), "red", "red", red) });
  expect(conflicts(read())).toEqual([]);
  // The author's own words do not give it back to the earlier one.
  type({ ...red, lead: "Red and Blue led with 165." });
  expect(conflicts(read())).toEqual([]);
});

/** What stands there while somebody turns one text into another at one caret: it is erased and typed letter by letter. */
function pressed(from: string, to: string): string[] {
  let [head, tail] = [0, 0];
  while (head < Math.min(from.length, to.length) && from[head] === to[head]) head++;
  while (tail < Math.min(from.length, to.length) - head && from.at(-1 - tail) === to.at(-1 - tail))
    tail++;
  const erased = letters(from.slice(head, from.length - tail));
  return ["", ...erased]
    .toReversed()
    .slice(1)
    .concat(letters(to.slice(head, to.length - tail)))
    .map((text) => from.slice(0, head) + text + from.slice(from.length - tail));
}
const reserve = "Keep 60 units of capacity in reserve.";
const weeks = "Keep 60 units of capacity in reserve for the next 2 weeks.";
const visit = "We had 3 visitors from head office.";
const visits = visit + " Next week we can take another 60 units.";
const line = (text: string): Lines => [["a", `We met. ${text} Thanks to all 9.`]];
it.each([
  ["adds a period", [reserve, weeks, weeks.replace("2", "3")]],
  ["deletes it and writes two", [reserve, "", visit, visits]],
  ["writes one more in front later", [reserve, "", visit, "All was well. " + visit]],
  [
    "parts it in two",
    [weeks, "Keep 60 units of capacity. We hold them in reserve for the next 2 weeks."],
  ],
  ["takes its number out", ["Gold led the shift with 170 units.", "Gold led the shift."]],
  ["writes the right number", [reserve, reserve.replace("60", "45")]],
] as const)(
  "keeps a sentence listed until somebody answers, also when the author %s",
  (_, texts) => {
    const [first] = texts;
    let random = 7;
    // The host saves while somebody types, at any letter.
    const isSaved = () => (random = (random * 1103515245 + 12345) % 2147483648) % 5 === 0;
    for (let round = 0; round < 12; round++) {
      const { type, back, run, read, named, doc } = outdated(
        [["a", "We met. Thanks to all 9."]],
        line(first),
      );
      expect(type(line(first))).toEqual([first]);
      for (const [i, to] of texts.entries()) {
        for (const text of pressed(texts[i - 1] ?? first, to)) if (isSaved()) type(line(text));
        expect(type(line(to))).toEqual(to ? [to] : []);
      }
      for (const text of texts.toReversed()) expect(back(line(text))).toEqual(text ? [text] : []);
      for (const text of texts) expect(back(line(text))).toEqual(text ? [text] : []);
      // One answer is about all of it. A sentence beside it is no part of it then, and other numbers ask again.
      const [place] = claimPlaces(read(), conflicts(read()));
      if (!place) throw new Error("Missing place");
      run({ kind: "confirm", groupIds: place.groupIds, readings: place.readings });
      expect(named()).toEqual([]);
      const more = texts.at(-1) + " We had 8 guests.";
      expect(type(line(more))).toEqual([]);
      run({ kind: "edit", report: doc(line(more), "110") });
      expect(named()).toEqual([texts.at(-1)]);
    }
  },
);

it("asks about a cell as long as a number that it was listed with stands in it", () => {
  const { run, read, type, named } = opened();
  run({ kind: "apply", change: correction(read(), "blue", "blue", blue) });
  const total = (text: string, red = "130") => {
    type({ ...blue, red, total: text });
    return named().slice(0, 1);
  };
  expect(total("285")).toEqual(["285"]);
  for (const text of pressed("285", "285 (as of 14:00)")) total(text);
  expect(total("285 (as of 14:00)")).toEqual(["285 (as of 14:00)"]);
  // Another number answers. The first one asks again, since somebody may only have corrected a slip.
  for (const text of ["2 (as of 14:00)", "295 (as of 14:00)", "295", ""])
    expect(total(text)).toEqual([text ? blue.lead : ""]);
  expect(total("285")).toEqual(["285"]);
  expect(total("285", "140")).toEqual(["285"]);
  run({ kind: "confirm", groupIds: [figures] });
  expect(total("285 units", "140")).toEqual([blue.lead]);
});

it("keeps both paragraphs of a divided place under one answer", () => {
  const { type, run, read, named, doc } = outdated([["a", ""]], [["a", weeks]]);
  const [head, tail] = [
    "Keep 60 units of capacity.",
    "We hold them in reserve for the next weeks.",
  ];
  expect(type([["a", head + " " + tail]])).toEqual([head + " " + tail]);
  const parted: Lines = [
    ["a", head],
    ["b", tail],
  ];
  const whole = head + " " + tail;
  expect(type(parted)).toEqual([whole]);
  const [place] = claimPlaces(read(), conflicts(read()));
  if (!place) throw new Error("Missing place");
  expect(place.ranges).toEqual([
    { id: "a", from: 0, to: head.length },
    { id: "b", from: 0, to: tail.length },
  ]);
  run({ kind: "confirm", groupIds: place.groupIds, readings: place.readings });
  expect(named()).toEqual([]);
  expect(type([["a", whole]])).toEqual([]);
  expect(type(parted)).toEqual([]);
  run({ kind: "edit", report: doc(parted, "150") });
  expect(named()).toEqual([whole]);
});

it.each([false, true])(
  "knows after a long text in its place whether it was answered: %s",
  (yes) => {
    const long = letters(
      "The night shift asked for more room near the loading ramp. We talked to 2 teams.",
    );
    const { run, read, named, type, back } = outdated([["a", ""]], [["a", "Gold led with 170."]]);
    const first = "Gold led the shift.";
    type([["a", first]]);
    if (yes) run({ kind: "confirm", groupIds: conflicts(read()) });
    for (const text of ["", ...long]) type([["a", text]]);
    for (const text of ["", first]) back([["a", text]]);
    expect(named()).toEqual(yes ? [] : [first]);
  },
);

it("counts a sentence without a number only if it had one before", () => {
  const { type, back } = outdated([["a", ""]], [["a", "All went well."]]);
  expect(type([["a", "Most went well."]])).toEqual([]);
  // Undo takes the number away again, and with it the question.
  expect(type([["a", "Most of 9 went well."]])).toEqual([]);
  expect(back([["a", "Most went well."]])).toEqual([]);
});

it("keeps an author's decision through a running task but allows a fresh request and Undo", () => {
  const { run, read, type, named, refused } = opened();
  run({ kind: "apply", change: correction(read(), "blue", "blue", blue) });
  const now = { ...blue, red: "130" };
  type(now);
  const since = { generation: read().generation, report: read().draft };
  const [total] = claimPlaces(read(), conflicts(read()));
  if (!total) throw Error("Missing total");
  const { groupIds, readings } = total;
  run({ kind: "confirm", groupIds, readings });
  expect(named()).toEqual([blue.lead]);
  expect(refused({ kind: "confirm", groupIds, readings })).toBe("conflict");
  const state = read();
  const change = proposeEdit(state, "job", "Update total", report({ ...now, total: "295" }), [
    "table",
  ]);
  const running = next(state, { kind: "apply", change, since });
  expect(contentAt(running.draft, "total")?.text).toBe("285");
  expect(findGroup(running, "job-edit")?.status).toBe("pending");
  const newInput = { ...now, red: "140" };
  const reread = next(state, {
    kind: "apply",
    since,
    change: proposeEdit(state, "input", "Correct input", report(newInput)),
  });
  expect(contentAt(reread.draft, "red")?.text).toBe("140");
  const recalculated = next(reread, {
    kind: "apply",
    since,
    change: proposeEdit(reread, "summary", "Update total", report({ ...newInput, total: "305" }), [
      "table",
    ]),
  });
  expect(findGroup(recalculated, "summary-edit")?.status).toBe("pending");
  const later = next(state, {
    kind: "apply",
    change,
    since: { generation: state.generation, report: state.draft },
  });
  expect(contentAt(later.draft, "total")?.text).toBe("295");
  run({ kind: "reopen", groupIds, readings });
  expect(named()).toEqual(["285", blue.lead]);
  expect(refused({ kind: "reopen", groupIds, readings })).toBe("conflict");
  run({ kind: "confirm", groupIds, readings });
  type({ ...now, red: "140" });
  expect(refused({ kind: "reopen", groupIds, readings })).toBe("conflict");
});
