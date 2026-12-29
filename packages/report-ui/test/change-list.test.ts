import {
  applyDocument,
  type ChangeGroup,
  createDocument,
  type DocumentCommand,
  type DocumentState,
  operationFor,
  proposeEdit,
  type Report,
} from "@keel-kit/documents";
import { expect, it } from "vitest";
import { type ReportChange, redoBlocked, reportChanges } from "../src/change-list.ts";

type Block = Report["blocks"][number];
const paragraph = (id: string, text: string): Block => ({ kind: "paragraph", id, text, marks: [] });
const table = (units: string): Block => ({
  kind: "table",
  id: "table",
  rows: [{ id: "row", cells: [{ id: "units", text: units, marks: [] }] }],
});
const text = (lead: string, units = "224"): Report => ({
  blocks: [paragraph("lead", lead), table(units)],
});
const START = "South made 412 boats. North made none.";
const word = (key: string) => expect.objectContaining({ key });

function opened(report = text(START)) {
  let state = createDocument({ id: "r", title: "R", author: "a", revisionId: "one", report });
  const run = (command: DocumentCommand) => {
    const next = applyDocument(state, operationFor(state, "op" + state.generation, command));
    if (!next.ok) throw next.error;
    state = next.value;
  };
  const read = () => state;
  const change = (id: string): ReportChange | undefined =>
    reportChanges(state).find((c) => c.id === id);
  const shown = (id: string) =>
    change(id)?.edits.map((e) => [e.before, e.after, e.range?.id, e.range?.from, e.range?.to]);
  return { run, read, change, shown };
}
const edit = (leaf: string, from: number, before: string, after: string) => ({
  range: { id: leaf, from, to: from + before.length },
  before,
  after,
});
/** The table comes first here, and each edit is only the digits that differ. */
function corrected(state: DocumentState, id: string) {
  const edits = [edit("units", 1, "24", "49"), edit("lead", 12, "12", "37")];
  const groups: ChangeGroup[] = [{ id, title: "Correct", status: "pending", edits }];
  return { id: "set-" + id, documentId: "r", base: "one", generation: state.generation, groups };
}

const places = (first: number | undefined, second: number | undefined) => [
  [
    "412",
    "437",
    ...(first === undefined ? [undefined, undefined, undefined] : ["lead", first, first + 3]),
  ],
  ["224", "249", ...(second === undefined ? [undefined, undefined, undefined] : ["units", 0, 3])],
];

it("tells what became of a change, in whole numbers and in the order of the text", () => {
  const { run, read, change, shown } = opened();
  run({ kind: "propose", change: corrected(read(), "open") });
  expect(change("open")?.status).toBe("open");
  expect(shown("open")).toEqual(places(11, 0));
  run({ kind: "accept", groupId: "open" });
  expect(change("open")).toMatchObject({ status: "accepted", present: true });
  expect(shown("open")).toEqual(places(11, 0));
  // A suggestion that is taken back waits again.
  run({ kind: "undo", groupId: "open" });
  expect(change("open")?.status).toBe("open");
  expect(shown("open")).toEqual(places(11, 0));
  run({ kind: "apply", change: corrected(read(), "direct") });
  expect(change("direct")).toMatchObject({ status: "edited", present: true });
  // The text reads as the older one wants it, so nothing is left to decide there.
  expect(change("open")).toMatchObject({ status: "accepted", blocked: word("already") });
  // The author wrote another number in one place. The other one still stands.
  run({ kind: "edit", report: text(START.replace("412", "999"), "249") });
  expect(change("direct")).toMatchObject({ status: "edited", present: false });
  expect(shown("direct")).toEqual(places(undefined, 0));
});

it("names what a suggestion needs with the word on the button, and says when that was rejected", () => {
  const { run, read, change } = opened();
  const first = corrected(read(), "first");
  const more: ChangeGroup = {
    ...first.groups[0]!,
    id: "second",
    edits: [{ range: { id: "lead", from: 22, to: 27 }, before: "North", after: "South" }],
    dependsOn: ["first"],
  };
  run({ kind: "propose", change: { ...first, groups: [...first.groups, more] } });
  expect(change("second")).toMatchObject({ blocked: word("requires"), needs: ["first"] });
  run({ kind: "reject", groupId: "first" });
  expect(change("second")).toMatchObject({ blocked: word("requiresRejected"), needs: ["first"] });
});

it("says that figures changed since: a suggestion can be used anyway, an undone edit stays out", () => {
  const { run, read, change } = opened();
  const lead = edit("lead", 11, "412", "437");
  const group = (id: string): ChangeGroup => ({
    id,
    title: id,
    status: "pending",
    edits: [lead],
    restsOn: ["table"],
  });
  const written = (id: string) => ({ ...corrected(read(), id), groups: [group(id)] });
  run({ kind: "propose", change: written("open") });
  run({ kind: "apply", change: written("direct") });
  run({ kind: "undo", groupId: "direct" });
  expect(redoBlocked(read(), ["direct"])).toBeUndefined();
  run({ kind: "edit", report: text(START, "300") });
  expect(change("open")).toMatchObject({
    outdated: true,
    blocked: undefined,
    edits: [{ before: "412", after: "437" }],
  });
  expect(change("direct")).toMatchObject({ status: "undone", blocked: word("redoFigures") });
  expect(redoBlocked(read(), ["direct"])).toEqual(word("redoFigures"));
  run({ kind: "edit", report: text(START.replace("412", "500")) });
  expect(change("direct")).toMatchObject({ blocked: word("redoLate") });
});

it("shows added blocks as the blocks they become, and offers them again after undo", () => {
  const { run, read, change } = opened();
  const added: Report = {
    blocks: [
      { id: "title", text: "Boats", marks: [], kind: "heading" },
      ...text(START).blocks,
      paragraph("note", "Counted by hand."),
    ],
  };
  run({ kind: "propose", change: proposeEdit(read(), "add", "Add a note", added) });
  const seen = () => change("add-edit")?.edits;
  expect(seen()).toMatchObject([
    { after: "Boats", range: { id: "lead", from: 0 }, block: { kind: "heading", first: true } },
    { after: "Counted by hand.", range: { id: "units", from: 3 }, block: { kind: "paragraph" } },
  ]);
  run({ kind: "accept", groupId: "add-edit" });
  run({ kind: "undo", groupId: "add-edit" });
  expect(change("add-edit")).toMatchObject({ status: "open", blocked: undefined });
  run({ kind: "accept", groupId: "add-edit" });
  expect(read().draft).toEqual(added);
});
