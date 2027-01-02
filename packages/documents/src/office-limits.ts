import { leaves } from "./content.ts";
import { coordinates } from "./formula.ts";
import type { Report } from "./schema.ts";
import { hasSlides } from "./slide-blocks.ts";
import { type Workbook, workbookRange, workbookTable } from "./workbook.ts";

export type OfficeIssue = "text" | "table" | "sheet" | "chart" | "cell" | "mixed";

function validXml(s: string) {
  if (!s.isWellFormed()) return false;
  for (const ch of s) {
    const n = ch.charCodeAt(0);
    if ((n < 32 && n !== 9 && n !== 10 && n !== 13) || n === 65534 || n === 65535) return false;
  }
  return true;
}

const absolute = (id: string) => id.replace(/^([A-Z]+)(\d+)$/, "$$$1$$$2");

/** One category or value sequence must follow a single row or column. */
export function seriesRange(book: Workbook, range: string): string | undefined {
  const cells = workbookRange(book, range);
  const first = cells[0],
    last = cells.at(-1);
  if (!first || !last) return undefined;
  const a = coordinates(first),
    b = coordinates(last);
  if (!a || !b || (a.row !== b.row && a.column !== b.column)) return undefined;
  return absolute(first) + ":" + absolute(last);
}

/** Check the target editor's limits before handing off an editable file. */
export function officeIssue(value: Report | Workbook): OfficeIssue | undefined {
  if ("blocks" in value) {
    if (hasSlides(value) || workbookTable(value)) return "mixed";
    for (const block of value.blocks) {
      if (block.kind === "table" && block.rows.some((row) => row.cells.length > 63)) return "table";
    }
    return leaves(value).every(({ text }) => validXml(text)) ? undefined : "text";
  }
  if (value.rows.length > 1_048_576 || (value.rows[0]?.length ?? 0) > 16_384) return "sheet";
  for (const cell of value.cells.values()) {
    if (cell.error) return "cell";
    if (!validXml(cell.input)) return "text";
    if (cell.input.length > 32_767 || cell.input.split("\n").length > 254) return "sheet";
    if (typeof cell.value === "number") {
      const n = Math.abs(cell.value);
      if (!Number.isFinite(n) || (n > 0 && n < 2.2251e-308)) return "sheet";
      if (
        !cell.input.startsWith("=") &&
        (n > 9.99999999999999e307 || Number(n.toPrecision(15)) !== n)
      )
        return "sheet";
    }
    // Only SUM and AVERAGE take commas here. Both accept up to 255 arguments.
    if (
      cell.input.startsWith("=") &&
      cell.input.split(")").some((arg) => arg.split(",").length > 255)
    )
      return "cell";
  }
  const { chart } = value.layout;
  if (chart) {
    if (!validXml(chart.title)) return "text";
    if (!value.chart || !seriesRange(value, chart.labels) || !seriesRange(value, chart.values))
      return "chart";
  }
  return undefined;
}
