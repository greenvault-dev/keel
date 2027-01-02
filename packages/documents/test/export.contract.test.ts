import { expect, it } from "vitest";
import { makePresentation, makeWorkbook, planExport, type Slide } from "../src/index.ts";
import { report, seed, step } from "./report.ts";

it("keeps author material and identifiers out of the selected audience version", () => {
  const slide: Slide = {
    id: "internal",
    title: "Welcome",
    body: "Look up",
    notes: "private cue",
    graphic: { kind: "question", points: [] },
    layout: "split",
    compact: false,
  };
  const original = makePresentation({
    source: { documentId: "internal", revisionId: "internal", title: "internal" },
    slides: [
      {
        ...slide,
        hidden: true,
        id: "internal backup",
        title: "private topic",
        graphic: { kind: "bars", points: [{ label: "private data", value: 5 }] },
      },
      slide,
    ],
  });
  const approved = step(seed(original), { kind: "approve", revisionId: "one", copyId: "frozen" });
  const state = step(approved, {
    kind: "edit",
    report: makePresentation({ slides: [{ ...slide, title: "Later" }] }),
  });
  const before = JSON.stringify(state);
  const plan = planExport(state, { revisionId: "one", approvedId: "frozen" });
  expect(plan).toMatchObject({
    hiddenSlides: 1,
    speakerNotes: [1, 2],
    formats: ["pdf"],
    content: { kind: "slides", slides: [{ title: "Welcome" }] },
  });
  expect(JSON.stringify(plan)).not.toMatch(/internal|Later|private/);
  expect(() => planExport(state, { revisionId: "one", approvedId: "missing" })).toThrow();
  expect(JSON.stringify(state)).toBe(before);
});

it("reports exclusions and invalid cells without changing the editable originals", () => {
  const state = seed(report("Published", "private note"));
  const plan = planExport(state, {}, { privateBlocks: ["note"], linked: true });
  expect(plan).toMatchObject({ documentNotes: 1, linked: true, formats: ["pdf", "docx"] });
  expect(JSON.stringify(plan)).not.toContain("private note");
  if (plan.content.kind !== "document") throw new Error("Missing document");
  plan.content.report.blocks.splice(0, 1);
  expect(state.draft.blocks).toHaveLength(2);
  const sheet = seed(makeWorkbook([["=unknown(A1)"]], { formats: {} }, "private note"));
  const invalid = planExport(sheet, {});
  expect(invalid).toMatchObject({
    formats: ["xlsx"],
    invalidCells: ["A1"],
    workbookNotes: 1,
    officeIssue: "cell",
  });
  expect(JSON.stringify(invalid)).not.toContain("private note");
});
