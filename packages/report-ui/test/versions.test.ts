import {
  applyDocument,
  createDocument,
  type DocumentCommand,
  type DocumentState,
  operationFor,
  proposeEdit,
  type Report,
  type TableBlock,
} from "@keel-kit/documents";
import { expect, it } from "vitest";
import { versionCommands } from "../src/commands.ts";
import {
  approveNotes,
  changedPart,
  comparisonStart,
  listedRevisions,
  mergeReports,
  notReady,
  numberOf,
  restoreNotes,
  restoring,
  versionLabel,
} from "../src/versions.ts";

type Block = Report["blocks"][number];
const paragraph = (id: string, text: string): Block => ({ kind: "paragraph", id, text, marks: [] });
const bold = (id: string, text: string): Block => ({
  kind: "paragraph",
  id,
  text,
  marks: [{ from: 0, to: text.length, kind: "strong" }],
});
const table = (...rows: [id: string, ...cells: string[]][]): TableBlock => ({
  kind: "table",
  id: "table",
  rows: rows.map(([id, ...cells]) => ({
    id,
    cells: cells.map((text, i) => ({ id: id + i, text, marks: [] })),
  })),
});
const report = (...blocks: Block[]): Report => ({ blocks });
const names = (value: Report) =>
  value.blocks.map((b) => (b.kind === "table" ? b.rows.map((r) => r.id).join() : b.text));
/** The text a reader sees, block by block, with the marks on it. */
function seen(before: Report, after: Report) {
  const { whole, changes, marks, formatting } = mergeReports(before, after);
  return {
    whole: names(whole),
    changes: names(changes),
    marks: marks.map((m) => [m.range.id, m.replacement ?? m.label]),
    formatting,
  };
}
const label = (key: string) => expect.objectContaining({ key });

it("shows words, added, removed and moved blocks in one text", () => {
  const [a, b, c] = [paragraph("a", "One"), paragraph("b", "Two units"), paragraph("c", "Three")];
  expect(seen(report(a, b), report(a, b))).toEqual({
    whole: ["One", "Two units"],
    changes: [],
    marks: [],
    formatting: false,
  });
  expect(seen(report(a, b), report(a, paragraph("b", "Two tons"), c))).toEqual({
    whole: ["One", "Two units", "Three"],
    changes: ["Two units", "Three"],
    marks: [
      ["b", "tons"],
      ["c", label("added")],
    ],
    formatting: false,
  });
  expect(seen(report(a, b, c), report(b, c, a))).toMatchObject({
    whole: ["One", "Two units", "Three", "One"],
    changes: ["One", "One"],
    marks: [
      ["was:a", ""],
      ["a", label("added")],
    ],
  });
});

it("shows what is gone ahead of what came in its place", () => {
  const [a, b, c] = [paragraph("a", "One"), paragraph("b", "Two"), paragraph("c", "New")];
  expect(seen(report(b, a), report(c, a)).whole).toEqual(["Two", "New", "One"]);
});

it("shows the headings and the rows of a table that differ", () => {
  const before = table(["head", "Line", "Units"], ["x", "A", "170"], ["y", "B", "60"]);
  const after = table(
    ["head", "Line", "Units"],
    ["x", "A", "125"],
    ["y", "B", "60"],
    ["z", "C", ""],
  );
  expect(seen(report(before), report(after))).toMatchObject({
    whole: ["head,x,y,z"],
    changes: ["head,x,z"],
    marks: [
      ["x1", "125"],
      ["z0", label("added")],
    ],
  });
  const merged = mergeReports(report(before), report(after));
  expect(names(changedPart(report(before), merged))).toEqual(["head,x"]);
  expect(names(changedPart(report(after), merged))).toEqual(["head,x,z"]);
});

it("says when only the formatting differs", () => {
  expect(seen(report(paragraph("a", "One")), report(bold("a", "One")))).toMatchObject({
    changes: ["One"],
    marks: [["a", label("format")]],
    formatting: true,
  });
});

it("says what restoring keeps, in the words of what it does", () => {
  let state: DocumentState = createDocument({
    id: "report",
    author: "author",
    title: "Output",
    report: report(paragraph("a", "One")),
    revisionId: "first",
  });
  let n = 0;
  function apply(command: DocumentCommand) {
    const next = applyDocument(state, operationFor(state, "op" + ++n, command));
    if (!next.ok) throw next.error;
    state = next.value;
  }
  const suggest = (id: string, ...blocks: Block[]) =>
    apply({ kind: "propose", change: proposeEdit(state, id, id, report(...blocks)) });
  apply({ kind: "edit", report: report(paragraph("a", "One"), paragraph("b", "Two")) });
  suggest("here", paragraph("a", "One more"), paragraph("b", "Two"));
  suggest("there", paragraph("a", "One"), paragraph("b", "Two more"));
  apply({ kind: "save", revisionId: "second" });
  // The draft is what the second revision holds, so nothing has to be kept apart. The first one has the words of
  // one suggestion, and it does not have the paragraph of the other.
  expect(restoreNotes(state, "first")).toEqual([
    label("restoreKnown"),
    expect.objectContaining({ key: "restoreStrands", args: { n: 1 } }),
  ]);
  apply({ kind: "edit", report: report(paragraph("a", "Two")) });
  expect(restoreNotes(state, "first")[0]).toMatchObject({
    key: "restoreKeeps",
    args: { n: 1, kept: 3 },
  });
  apply(restoring(state, "first", "kept"));
  expect(state.revisions.map((r) => r.id)).toEqual(["first", "second", "kept"]);
  expect(state.draft).toEqual(report(paragraph("a", "One")));
});

const run = () => {};
it("lists only what a place can do with a version, under names of its own", () => {
  expect(versionCommands({})).toEqual([]);
  const all = versionCommands({
    open: run,
    openDraft: run,
    compare: run,
    source: run,
    link: "/desk",
    restore: run,
    approve: run,
  });
  expect(all.map((c) => c.id)).toEqual([
    "open",
    "open-draft",
    "compare",
    "restore",
    "source",
    "copy-link",
    "approve",
  ]);
});

it("compares the draft with the latest version that differs from it", () => {
  let state = createDocument({
    id: "report",
    title: "Report",
    author: "author",
    revisionId: "one",
    report: report(paragraph("p", "First")),
  });
  const step = (command: DocumentCommand) => {
    const next = applyDocument(state, operationFor(state, String(state.generation), command));
    if (!next.ok) throw new Error(next.error.message);
    state = next.value;
  };
  expect(comparisonStart(state)).toBe("one");
  step({ kind: "edit", report: report(paragraph("p", "Second")) });
  expect(comparisonStart(state)).toBe("one");
  step({ kind: "save", revisionId: "two" });
  expect(comparisonStart(state)).toBe("one");
  step({ kind: "edit", report: report(paragraph("p", "Third")) });
  expect(comparisonStart(state)).toBe("two");
});

it("lists the result of a task under a name of its own, without a number or an approval", () => {
  let state = createDocument({
    id: "report",
    title: "Report",
    author: "author",
    revisionId: "one",
    report: report(paragraph("p", "First")),
  });
  const step = (command: DocumentCommand) => {
    const next = applyDocument(state, operationFor(state, String(state.generation), command));
    if (!next.ok) throw new Error(next.error.message);
    state = next.value;
  };
  const origin = { sessionKey: "job", turnId: "turn", itemId: "item" };
  step({ kind: "edit", report: report(paragraph("p", "Second")) });
  step({ kind: "save", revisionId: "end", result: origin });
  step({ kind: "edit", report: report(paragraph("p", "Third")) });
  expect(listedRevisions(state).map(({ id }) => id)).toEqual(["one", "end"]);
  expect(versionLabel(state, "end")).toEqual(label("result"));
  const resultName = ({ sessionKey }: typeof origin) =>
    sessionKey === "job" ? "Audit" : undefined;
  expect(versionLabel(state, "end", { resultName })).toMatchObject({
    key: "resultOf",
    args: { title: "Audit" },
  });
  expect(restoreNotes(state, "end")).toEqual([
    expect.objectContaining({ key: "restoreResultKeeps", args: { kept: 2 } }),
  ]);
  expect(approveNotes(state, "end", true)).toEqual([label("approveResult")]);
  expect(notReady(state, state.revisions[1])).toEqual(label("approveResult"));
  // Only the draft can take it on to a number.
  expect(numberOf(state, "end")).toBe(2);
  step(restoring(state, "end", "kept"));
  expect(state.draft).toEqual(report(paragraph("p", "Second")));
  expect(listedRevisions(state).map(({ id }) => id)).toEqual(["one", "end", "kept"]);
});
