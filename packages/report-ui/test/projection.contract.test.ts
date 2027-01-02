import {
  applyDocument,
  createDocument,
  makePresentation,
  operationFor,
  type Report,
} from "@keel-kit/documents";
import { expect, it } from "vitest";
import { filtered, sections, visibleReport } from "../src/projection.ts";

const report = (text: string): Report => ({
  blocks: [{ kind: "paragraph", text, id: "p", marks: [] }],
});
it("resumes a proposal separately from the editable draft and its saved version", () => {
  const initial = createDocument({
    id: "report",
    revisionId: "one",
    author: "author",
    title: "Report",
    report: report("Saved"),
  });
  const draft = applyDocument(
    initial,
    operationFor(initial, "type", { kind: "edit", report: report("Working") }),
  );
  if (!draft.ok) throw draft.error;
  const proposed = applyDocument(
    draft.value,
    operationFor(draft.value, "suggest", {
      kind: "suggest",
      id: "change",
      title: "Text",
      report: report("Suggestion"),
    }),
  );
  if (!proposed.ok) throw proposed.error;
  const saved = proposed.value;
  expect(visibleReport(saved, { pane: "report", mode: "reviewing" })).toEqual(report("Suggestion"));
  expect(visibleReport(saved, { pane: "report", mode: "editing" })).toEqual(report("Working"));
  expect(visibleReport(saved, { pane: "report", mode: "reviewing", revisionId: "one" })).toEqual(
    report("Saved"),
  );
  expect(() =>
    visibleReport(saved, { pane: "report", mode: "editing", revisionId: "missing" }),
  ).toThrow();
});
it("filters preview rows without copying hidden cells or identifiers", () => {
  const rows = ["Team", "Red", "Blue"].map((text) => ({
    id: text,
    cells: [{ id: text + "-value", text, marks: [] }],
  }));
  expect(sections({ blocks: [{ id: "table", kind: "table", rows }] }, "blue")).toEqual([
    { kind: "table", rows: [["Team"], ["Blue"]], numeric: [] },
  ]);
});

it("keeps speaker notes out of report previews", () => {
  const value = makePresentation({
    source: { documentId: "plan", revisionId: "first", title: "Plan" },
    slides: [
      {
        id: "opening",
        title: "Volume",
        body: "Up",
        notes: "Ask for feedback",
        layout: "split",
        compact: false,
        graphic: { kind: "question", points: [] },
      },
    ],
  });
  expect(JSON.stringify(filtered(value, ""))).not.toContain("Ask for feedback");
  expect(sections(value, "")).toEqual([
    { kind: "heading", text: "Volume" },
    { kind: "paragraph", text: "Up" },
  ]);
});
