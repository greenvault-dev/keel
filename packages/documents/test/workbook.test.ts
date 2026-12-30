import { expect, it } from "vitest";
import {
  calculateWorkbook,
  contentAt,
  makeWorkbook,
  projectChange,
  proposeEdit,
  type Report,
  ReportSchema,
  workbookEdit,
  workbookNumbers,
  workbookRange,
  workbookReferences,
} from "../src/index.ts";
import { report, seed, step } from "./report.ts";

function changed(before: Report, inputs: Record<string, string>) {
  const after = workbookEdit(before, inputs);
  if (!after) throw new Error("Missing cell");
  return after;
}
function book(value: Report) {
  const calculated = calculateWorkbook(value);
  if (!calculated) throw new Error("Missing workbook");
  return calculated;
}

it("recomputes the saved sheet from unrounded inputs and keeps independent changes through undo", () => {
  const initial = makeWorkbook(
    [
      ["Team", "Plan", "Count", "Rate"],
      ["One", "115", "120", "=(C2-B2)/B2"],
      ["Two", "142", "150", "=(C3-B3)/B3"],
      ["Three", "170", "170", "=(C4-B4)/B4"],
      ["Total", "=SUM(B2:B4)", "=SUM(C2:C4)", "=(C5-B5)/B5"],
      ["Mean", "", "", "=AVERAGE(D2:D4)"],
    ],
    {
      formats: { D5: "percent", D6: "percent" },
      chart: { title: "Count", labels: "A2:A4", values: "C2:C4" },
    },
    "Original note",
  );
  contentAt(initial, "C4")?.marks.push({ kind: "strong", from: 0, to: 3 });
  contentAt(initial, "note")?.marks.push({ kind: "em", from: 9, to: 13 });
  const before = book(initial);
  expect(workbookRange(before, "C4:b3")).toEqual(["B3", "C3", "B4", "C4"]);
  expect(workbookRange(before, "A1:ZZ99999999")).toEqual([]);
  const format = workbookNumbers("en");
  const total = before.cells.get("D5"),
    mean = before.cells.get("D6");
  if (!total || !mean) throw new Error("Missing rates");
  expect(total.references).toEqual(["C5", "B5"]);
  expect(total.value).toBe(13 / 427);
  expect([format(total), format(mean), format(total, true), format(mean, true)]).toEqual([
    "3%",
    "3%",
    "3.0445%",
    "3.3272%",
  ]);
  expect(before.chart?.limit).toBe(200);
  let state = seed(initial);
  const correction = changed(state.draft, { C4: "145" });
  const change = proposeEdit(state, "count", "Correct count", correction);
  state = step(state, { kind: "propose", change });
  const preview = projectChange(state, "count-edit");
  expect(preview.ok && book(preview.value.report).chart?.limit).toBe(150);
  expect(book(state.draft).cells.get("C5")?.value).toBe(440);
  state = step(state, { kind: "accept", groupId: "count-edit" });
  state = step(state, { kind: "save", revisionId: "corrected" });
  const saved = book(state.draft);
  expect(saved.cells.get("C5")?.value).toBe(415);
  expect(saved.chart?.points[2]).toEqual({ address: "C4", label: "Three", value: 145 });
  expect(contentAt(state.draft, "C4")?.marks).toEqual(contentAt(initial, "C4")?.marks);
  state = step(state, { kind: "edit", report: changed(state.draft, { note: "Later note" }) });
  const undone = step(state, { kind: "undo", groupId: "count-edit" });
  expect(undone.draft).toEqual(changed(initial, { note: "Later note" }));
  expect(contentAt(undone.draft, "note")?.marks).toEqual([{ kind: "em", from: 6, to: 10 }]);
  expect(book(undone.draft).chart).toEqual(before.chart);
  expect(step(undone, { kind: "redo", groupId: "count-edit" }).draft).toEqual(state.draft);
});

it("isolates expression errors and does not plot stale data or turn ordinary report text into formulas", () => {
  const rows = [
    [
      "=B1",
      "=A1",
      "=B1+3",
      "=A3",
      "=X(1)",
      "=4/0",
      "=2*",
      "label",
      "=H1",
      "=-2*(4+1)",
      "=".padEnd(2050, "2"),
    ],
  ];
  const input = makeWorkbook(rows, {
    formats: {},
    chart: { title: "Count", labels: "H1", values: "C1" },
  });
  const calculated = book(input);
  expect([...calculated.cells.values()].map((c) => c.error ?? c.value)).toEqual([
    "cycle",
    "cycle",
    "cycle",
    "reference",
    "unsupported",
    "division",
    "syntax",
    "label",
    "value",
    -10,
    "limit",
  ]);
  expect(calculated.chart).toBeUndefined();
  expect(workbookReferences("=sum(b2:c4)+D5")).toEqual([
    { range: "B2:C4", from: 5, to: 10 },
    { range: "D5", from: 12, to: 14 },
  ]);
  expect(workbookEdit(input, { J1: "0", A3: "missing" })).toBeUndefined();
  expect(calculateWorkbook(report("=1+1"))).toBeUndefined();
  const original = contentAt(input, "J1");
  if (original) original.id = "A2";
  expect(ReportSchema.safeParse(input).success).toBe(false);
});
