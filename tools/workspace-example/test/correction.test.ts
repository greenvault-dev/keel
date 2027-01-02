import {
  contentAt,
  makePresentation,
  presentationOf,
  type Report,
  slideFieldId,
  workbookEdit,
} from "@keel-kit/documents";
import { expect, it } from "vitest";
import { insertCounts, projectCorrection } from "../src/correction.ts";
import { fixtures } from "../src/fixture.ts";
import { briefing } from "../src/presentation.ts";

function example() {
  const seeds = fixtures();
  const report = seeds.find(({ state }) => state.id === "shift")?.state.draft;
  const book = seeds.find(({ state }) => state.id === "workbook")?.state.draft;
  const corrected = book && workbookEdit(book, { C4: "=C3-5" });
  if (!book || !report || !corrected) throw Error("Missing example data");
  return { book, report, corrected };
}

it("links a selection even when the counts match and refreshes the total separately", () => {
  const { book, report, corrected } = example();
  expect(insertCounts(book, ["C4"], report)).toEqual(report);
  expect(insertCounts(book, ["B4"], report)).toBeUndefined();
  const inserted = insertCounts(corrected, ["C4"], report);
  if (!inserted) throw Error("Missing count");
  expect(contentAt(inserted, "Gold-value")?.text).toBe("145");
  expect(contentAt(inserted, "Total-value")?.text).toBe("440");
  const refreshed = projectCorrection(
    corrected,
    corrected,
    ["C4"],
    inserted,
    inserted,
    ["Total-value", "ranking"],
    [],
    report,
  );
  if (!refreshed) throw Error("Missing refresh");
  expect(contentAt(refreshed.report, "Total-value")?.text).toBe("415");
  expect(contentAt(refreshed.report, "ranking")?.text).toBe("Blue led the shift with 150 units.");
  expect(
    projectCorrection(corrected, corrected, ["C4"], refreshed.report, inserted, [], [], report)
      ?.places,
  ).toMatchObject([{ id: "recommendation", after: "Keep 85 units of capacity in reserve." }]);
});

it("tracks a reordered slide, preserves private words and leaves ambiguous edits for the author", () => {
  const { book, report, corrected } = example();
  const source = { documentId: "shift", revisionId: "original", title: "Shift" };
  const { slides } = briefing(source, report);
  const teams = slides.find((s) => s.id === "teams");
  if (!teams) throw Error("Missing comparison");
  teams.layout = "flip";
  teams.notes += " My cue.";
  teams.title = "Check whether Gold led the shift";
  const deck = makePresentation({ source, slides: [teams, ...slides.filter((s) => s !== teams)] });
  const project = (target: Report, selected: string[] = []) =>
    projectCorrection(book, corrected, ["C4"], target, report, selected);
  const offered = project(deck)?.places.filter((p) => p.group === "Slide 1");
  expect(offered?.find((p) => p.kind === "title")).toMatchObject({ manual: true });
  const chartOnly = project(
    deck,
    offered?.filter((p) => p.kind === "graphic").map((p) => p.id),
  );
  if (!chartOnly) throw Error("Missing chart");
  expect(presentationOf(chartOnly.report)?.slides[0]?.graphic.points.at(-1)?.value).toBe(145);
  expect(presentationOf(deck)?.slides[0]?.graphic.points.at(-1)?.value).toBe(170);
  expect(
    project(chartOnly.report)
      ?.places.filter((p) => p.group === "Slide 1")
      .map((p) => p.kind),
  ).toEqual(["title", "body", "notes"]);
  const changed = project(
    deck,
    offered?.map((p) => p.id),
  );
  if (!changed) throw Error("Missing refresh");
  const current = presentationOf(changed.report)?.slides[0];
  expect(current).toMatchObject({
    layout: "flip",
    title: teams.title,
    notes: "Pause here. Ask the team leads what helped Blue this shift. My cue.",
    body: "Blue made 150 units, 5 more than Gold.",
  });
  expect(current?.graphic.points.at(-1)?.value).toBe(145);
  const restored = projectCorrection(
    book,
    book,
    ["C4"],
    changed.report,
    report,
    [slideFieldId("teams", "notes")],
    [corrected],
  );
  if (!restored) throw Error("Missing return");
  expect(presentationOf(restored.report)?.slides[0]?.notes).toBe(teams.notes);
  expect(restored.places.map((p) => p.kind).toSorted()).toEqual(["body", "graphic", "notes"]);
});
