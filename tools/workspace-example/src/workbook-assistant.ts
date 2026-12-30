// The workbook's short script uses the same sheet calculation as the formula bar. Every write goes
// through the host's normal edit or suggestion tool, including one atomic change for a range.
import {
  calculateWorkbook,
  type Report,
  type Workbook,
  workbookEdit,
  workbookRange,
} from "@keel-kit/documents";
import type { Plan } from "./assistant.ts";
import { bare, isQuestion, requestOf } from "./request.ts";
import type { Voice } from "./sentences.ts";

const address = /\b[A-Z]+\d+(?::[A-Z]+\d+)?\b/i;
const command =
  /^(?:(?:set|edit|update|change|suggest|correct|setze?|ändere?|schlage?|korrigiere?)\s+)?(?:cell\s+|zelle\s+)?([A-Z]+\d+(?::[A-Z]+\d+)?)\s*(?:(?:to|auf|mit)\s+|:\s*|(?==)|\s+)(.+)$/i;
const explain = /^(?:explain|show|tell|what|how|why|which|erklär|zeig|sag|was|wie|warum|welche)/iu;

function inspect(book: Workbook, range: string, voice: Voice): string {
  const { t, cell, list } = voice;
  const ids = workbookRange(book, range);
  const items = ids.flatMap((id) => {
    const current = book.cells.get(id);
    if (!current) return [];
    if (!current.input.startsWith("=")) return [id + " · " + cell(current)];
    const sign = current.format === "percent" || !Number.isInteger(current.value) ? " ≈ " : " = ";
    const detail = current.explanation ? current.explanation + sign : "";
    const inputs = current.references.flatMap((ref) => {
      const input = book.cells.get(ref);
      return input ? [ref + " (" + cell(input) + ")"] : [];
    });
    const display = cell(current, false);
    return [
      [
        id + " · " + current.input + " · " + detail + cell(current) + ".",
        ...(display !== cell(current) ? [t("cellsRounded", { display })] : []),
        ...(inputs.length ? [t("cellsInputs", { inputs: list(inputs) })] : []),
      ].join(" "),
    ];
  });
  return items.join("\n") || t("cellsInvalid");
}

/** These names are the headings of the example sheet. An explicit address always takes precedence. */
function question(text: string, selection: string | undefined) {
  const cell = address.exec(text)?.[0];
  if (cell) return cell.toUpperCase();
  if (/\b(?:rate|percentage|prozent|quote)\b/i.test(text)) return "E5";
  if (/\b(?:total|sum|summe|gesamt|insgesamt)\b/i.test(text)) return "C5";
  return selection;
}

interface Assignment {
  range: string;
  suggest: boolean;
  values: string[];
}

function assignment(text: string, book: Workbook): Assignment | undefined {
  const match = command.exec(text);
  if (match?.[1] && match[2]) {
    const range = match[1].toUpperCase();
    const raw = match[2].trim().replace(/\s+vor$/i, "");
    // A single formula can itself contain commas. Multiple formulas are separated by semicolons.
    const values = raw
      .split(raw.includes(";") || raw.startsWith("=") ? ";" : ",")
      .map((v) => v.trim());
    return { range, values, suggest: /^(?:suggest|schlage?)\s/i.test(text) };
  }
  // Accept the same team corrections as the report when exactly one plotted team has that name.
  const request = requestOf(text);
  if (
    request.kind !== "correct" ||
    request.beyond ||
    request.send ||
    request.note ||
    request.also?.length
  )
    return undefined;
  const { named, unclear, loose } = request.figures;
  const [first] = named;
  if (!first || named.size !== 1 || unclear.length || loose) return undefined;
  const [name, value] = first;
  const matches = book.chart?.points.filter((point) => point.label === name);
  if (matches?.length !== 1 || !matches[0]) return undefined;
  return { range: matches[0].address, suggest: request.suggest, values: [String(value)] };
}

export function workbookPlan(
  report: Report,
  text: string,
  selection: string | undefined,
  voice: Voice,
): Plan {
  const { t } = voice;
  const book = calculateWorkbook(report);
  const help = { say: t("workbookHelp") };
  if (!book) return help;
  const words = bare(text)
    .replace(/[.!?]+$/, "")
    .trim();
  if (isQuestion(text) || explain.test(words) || address.exec(words)?.[0] === words) {
    const range = question(words, selection);
    return range ? { say: inspect(book, range, voice) } : help;
  }
  const assignmentOf = assignment(words, book);
  if (!assignmentOf) return help;
  const { range, suggest, values } = assignmentOf;
  const targets = workbookRange(book, range);
  const invalid = { say: t("cellsInvalid") };
  if (!targets.length || targets.length !== values.length) return invalid;
  const edits = targets.flatMap((place, i) => {
    const before = book.cells.get(place)?.input;
    const after = values[i];
    return before !== undefined && after && before !== after ? [{ place, before, after }] : [];
  });
  if (values.some((value) => !value)) return invalid;
  if (!edits.length) return { say: t("cellsKept") };
  const proposed = workbookEdit(report, Object.fromEntries(edits.map((e) => [e.place, e.after])));
  const preview = proposed && calculateWorkbook(proposed);
  if (!preview) return invalid;
  for (const cell of preview.cells.values()) {
    const targeted = targets.includes(cell.address);
    if (cell.error && (targeted || !book.cells.get(cell.address)?.error))
      return { say: t("cellsError", { address: cell.address, reason: voice.cell(cell) }) };
    if (targeted && (cell.format === "text" || book.cells.get(cell.address)?.format === "text"))
      return invalid;
  }
  return {
    changes: [{ title: range, edits }],
    suggest,
    offer: t("cellsOffered", { range }),
    done: (_, after) => {
      const result = calculateWorkbook(after);
      const total = result?.cells.get("C5");
      const summary =
        total && !total.error && total.references.some((ref) => targets.includes(ref))
          ? t("cellsTotal", { address: total.address, value: voice.cell(total) })
          : result
            ? inspect(result, range, voice)
            : "";
      return t("cellsChanged", { range }) + " " + summary;
    },
  };
}
