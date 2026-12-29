import { expect, it } from "vitest";
import {
  type ChangeSet,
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
  // A total and a sentence that the author wrote are the author's own.
  type({ ...blue, red: "121", total: "286", lead: "Blue led." });
  expect(conflicts(read())).toEqual([]);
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
  // Written by hand it is the author's, also with the number that stood there.
  type({ ...red, green: "5", total: "" });
  type({ ...red, green: "5" });
  expect(claimValues(read(), all)).toEqual(["Blue led with 165."]);
  // One place that the author wrote does not speak for the others.
  type({ ...red, green: "5", lead: "Nobody led." });
  expect(claimValues(read(), all)).toEqual([]);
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
  expect(write(`Red led with 180. ${reserve} Well done.`)).toEqual([reserve, share]);
  expect(write(`Red led with 180. ${reserve} Well done.`, "120")).toEqual([]);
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
