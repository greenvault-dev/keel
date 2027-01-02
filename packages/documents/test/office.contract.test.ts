import { strFromU8, unzipSync } from "fflate";
import { expect, it } from "vitest";
import { calculateWorkbook, makeWorkbook } from "../src/index.ts";
import { writeDocx, writeXlsx } from "../src/office.ts";

function parts(bytes: Uint8Array) {
  return Object.fromEntries(
    Object.entries(unzipSync(bytes)).map(([path, data]) => [path, strFromU8(data)]),
  );
}

it("keeps document structure without workspace identities or active content", () => {
  const files = parts(
    writeDocx({
      blocks: [
        { kind: "heading", id: "internal-heading", text: "A & B", marks: [] },
        {
          kind: "paragraph",
          id: "internal-p",
          text: "bold italic\nnext",
          marks: [
            { kind: "strong", from: 0, to: 7 },
            { kind: "em", from: 5, to: 11 },
          ],
        },
        {
          kind: "table",
          id: "internal-t",
          rows: [{ id: "internal-r", cells: [{ id: "internal-c", text: "=<x>", marks: [] }] }],
        },
      ],
    }),
  );
  const body = files["word/document.xml"];
  expect(body).toContain('<w:pStyle w:val="Heading1"/>');
  expect(body).toContain("A &amp; B");
  expect(body).toContain("<w:b/><w:i/>");
  expect(body).toContain("<w:br/>");
  expect(body).toContain("<w:tc>");
  expect(body).toContain("=&lt;x&gt;");
  expect(JSON.stringify(files)).not.toMatch(/internal-|docProps|TargetMode|comments/);
});

it("regenerates one editable sheet with a native chart and refuses unverified formulas", () => {
  const report = makeWorkbook(
    [
      ["Team", "Count", "Rate"],
      ["A & B", "20", "=B2/B4"],
      ["+1+2", "30", "=B3/B4"],
      ["Total", "=sum(B2:B3)", "=AVERAGE(C2:C3)"],
    ],
    {
      formats: { C2: "percent" },
      chart: { title: "Total <units>", labels: "A2:A3", values: "B3:B2" },
    },
    "never-export",
  );
  const book = calculateWorkbook(report);
  const formula = book?.cells.get("B4");
  if (!book || !formula) throw new Error("Missing total");
  formula.value = 51;
  const files = parts(writeXlsx(book));
  const sheet = files["xl/worksheets/sheet1.xml"];
  const chart = files["xl/charts/chart1.xml"];
  expect(sheet).toContain("<f>SUM(B2:B3)</f><v>50</v>");
  expect(sheet).toContain('<c r="C2" s="1"><f>B2/B4</f><v>0.4</v>');
  expect(sheet).toContain("<f>AVERAGE(C2:C3)</f><v>0.5</v>");
  expect(sheet).toContain(">+1+2</t>");
  expect(chart).toContain("<c:f>Sheet1!$A$2:$A$3</c:f>");
  expect(chart).toContain("<c:f>Sheet1!$B$2:$B$3</c:f>");
  expect(chart).toContain("Total &lt;units&gt;");
  expect(JSON.stringify(files)).not.toMatch(/never-export|docProps|TargetMode|comments/);
  expect(formula.value).toBe(51);
  expect(() => writeDocx(report)).toThrow("mixed");
  formula.input = "=NOTSUPPORTED(B2)";
  expect(() => writeXlsx(book)).toThrow("cell");
});
