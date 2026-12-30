import { leaves, replace, textEdit } from "./content.ts";
import {
  addresses,
  type Expression,
  evaluate,
  expression,
  numericInput,
  workbookAddress,
} from "./formula.ts";
import {
  type Replacement,
  type Report,
  ReportSchema,
  type TableBlock,
  type WorkbookLayout,
} from "./schema.ts";

export { type WorkbookReference, workbookAddress, workbookReferences } from "./formula.ts";
export type WorkbookError =
  | "syntax"
  | "unsupported"
  | "reference"
  | "cycle"
  | "division"
  | "value"
  | "limit";
export interface WorkbookCell {
  address: string;
  input: string;
  value: number | string | null;
  error?: WorkbookError;
  references: string[];
  format: "percent" | "number" | "text";
  explanation: string;
}
export interface WorkbookChart {
  title: string;
  limit: number;
  minimum: number;
  points: { address: string; label: string; value: number }[];
}
export interface Workbook {
  rows: string[][];
  cells: ReadonlyMap<string, WorkbookCell>;
  chart?: WorkbookChart;
  layout: WorkbookLayout;
}

/** One input per address. Formulas and formatting survive revisions. Results are derived only. */
export function makeWorkbook(rows: string[][], layout: WorkbookLayout, note?: string): Report {
  return ReportSchema.parse({
    blocks: [
      {
        kind: "table",
        id: "sheet",
        workbook: layout,
        rows: rows.map((row, r) => ({
          id: "row-" + (r + 1),
          cells: row.map((text, c) => ({ id: workbookAddress(r, c), text, marks: [] })),
        })),
      },
      ...(note === undefined ? [] : [{ kind: "paragraph", id: "note", text: note, marks: [] }]),
    ],
  });
}

type Sheet = TableBlock & { workbook: WorkbookLayout };
export function workbookTable(report: Report): Sheet | undefined {
  return report.blocks.find(
    (block): block is Sheet => block.kind === "table" && block.workbook !== undefined,
  );
}

/** Addresses in reading order, independent of drag direction. Invalid selections return no addresses. */
export function workbookRange(workbook: Workbook, range: string): string[] {
  const ids = addresses(workbook.rows, range);
  return ids === "limit" ? [] : ids;
}

/** One replacement per cell, against the same snapshot. The caller chooses edit, apply or propose. */
export function workbookEdit(
  report: Report,
  inputs: Readonly<Record<string, string>>,
): Report | undefined {
  const sheet = workbookTable(report);
  if (!sheet) return undefined;
  const byId = new Map(leaves({ blocks: [sheet] }).map((cell) => [cell.id, cell]));
  const note = report.blocks.find((block) => block.kind === "paragraph" && block.id === "note");
  if (note?.kind === "paragraph") byId.set(note.id, note);
  const edits: Replacement[] = [];
  for (const [id, after] of Object.entries(inputs)) {
    const cell = byId.get(id);
    if (!cell || !after.isWellFormed()) return undefined;
    if (cell.text !== after) edits.push(textEdit(cell, after));
  }
  return edits.length ? replace(report, edits)?.report : report;
}

function chartFor(workbook: Workbook): WorkbookChart | undefined {
  const { chart } = workbook.layout;
  if (!chart) return undefined;
  const labels = workbookRange(workbook, chart.labels);
  const values = workbookRange(workbook, chart.values);
  if (!values.length || values.length !== labels.length) return undefined;
  const points: WorkbookChart["points"] = [];
  let low = 0,
    high = 0;
  for (const [i, address] of values.entries()) {
    const label = workbook.cells.get(labels[i] ?? "");
    const value = workbook.cells.get(address)?.value;
    if (!label || label.value === null || typeof value !== "number") return undefined;
    points.push({ address, label: String(label.value), value });
    low = Math.min(low, value);
    high = Math.max(high, value);
  }
  // Choose a 1, 2 or 5 multiple close to four intervals. Include zero for signed columns.
  const span = high - low || 1;
  const unit = 10 ** Math.floor(Math.log10(span / 4));
  const step = ([1, 2, 5, 10].find((n) => n * unit >= span / 4) ?? 10) * unit;
  const minimum = Math.floor(low / step) * step;
  const limit = high === 0 && low === 0 ? 1 : Math.ceil(high / step) * step;
  if (!Number.isFinite(limit - minimum) || limit <= minimum) return undefined;
  return { title: chart.title, limit, minimum, points };
}

/** Calculate from scratch after each edit or restore. Even long chains use a queue, not the call stack. */
export function calculateWorkbook(report: Report): Workbook | undefined {
  const sheet = workbookTable(report);
  if (!sheet) return undefined;
  const layout = sheet.workbook;
  const rows = sheet.rows.map((row) => row.cells.map((cell) => cell.id));
  const cells = new Map<string, WorkbookCell>();
  const formulas = new Map<string, Expression>();
  const dependents = new Map<string, WorkbookCell[]>();
  const waiting = new Map<string, number>();
  const queue: WorkbookCell[] = [];
  const budget = { remaining: 65_536 };
  for (const { id: address, text: input } of leaves({ blocks: [sheet] })) {
    const text = input.trim();
    const cell: WorkbookCell = {
      address,
      input,
      value: null,
      format: layout.formats[address] ?? "number",
      references: [],
      explanation: "",
    };
    cells.set(address, cell);
    if (input.startsWith("=")) {
      const expr = expression(rows, input, budget);
      cell.references = expr.references;
      if (expr.error) cell.error = expr.error;
      else {
        formulas.set(address, expr);
        if (expr.references.length) {
          waiting.set(address, expr.references.length);
          for (const ref of expr.references) {
            const list = dependents.get(ref) ?? [];
            list.push(cell);
            dependents.set(ref, list);
          }
          continue;
        }
      }
    } else if (text) {
      const number = numericInput(text);
      if (number === undefined) {
        cell.value = input;
        cell.format = "text";
      } else if (!Number.isFinite(number)) cell.error = "limit";
      else {
        cell.value = number;
        if (!layout.formats[address] && text.endsWith("%")) cell.format = "percent";
      }
    }
    queue.push(cell);
  }
  for (const cell of queue) {
    const expr = formulas.get(cell.address);
    if (expr) Object.assign(cell, evaluate(expr.parts, cells));
    for (const next of dependents.get(cell.address) ?? []) {
      const left = (waiting.get(next.address) ?? 0) - 1;
      if (left > 0) waiting.set(next.address, left);
      else {
        waiting.delete(next.address);
        queue.push(next);
      }
    }
  }
  // Anything still waiting is in a cycle or depends on one.
  for (const cell of cells.values()) if (waiting.has(cell.address)) cell.error = "cycle";
  const workbook: Workbook = { layout, rows, cells };
  const chart = chartFor(workbook);
  if (chart) workbook.chart = chart;
  return workbook;
}

/** Display detail is a view preference, never input to another calculation. */
export function workbookNumbers(locale: string): (cell: WorkbookCell, precise?: boolean) => string {
  const decimal = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
  const percent = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 0 });
  const detailed = new Intl.NumberFormat(locale, { maximumFractionDigits: 10 });
  const rate = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 4 });
  return (cell, precise = false) => {
    if (typeof cell.value !== "number") return cell.value ?? "";
    const format =
      cell.format === "percent" ? (precise ? rate : percent) : precise ? detailed : decimal;
    return format.format(cell.value);
  };
}
