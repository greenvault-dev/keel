// The invented figures of the examples, and the one place that calculates with a report's table.
import { systemClock } from "@keel-kit/base";
import { createFormatter } from "@keel-kit/copy";
import {
  type ClaimPlace,
  compareReports,
  contentAt,
  type Report,
  replace,
  workbookEdit,
  workbookTable,
} from "@keel-kit/documents";

/** The reports are written in English, whatever language a request comes in. */
export const formatter = createFormatter("en", systemClock);
export const capacity = 500;
export const counts = { Red: 120, Blue: 150, Gold: 170 };

/** A whole number as people write it: 1250, 1,250 or 1.250. */
export function wholeNumber(text: string): number | undefined {
  const digits = /^\d{1,3}(?:([.,])\d{3})(?:\1\d{3})*$/.test(text)
    ? text.replace(/[.,]/g, "")
    : text;
  return /^\d{1,9}$/.test(digits) ? Number(digits) : undefined;
}

export interface Row {
  name: string;
  place: string;
  text: string;
}
export interface Sheet {
  /** The rows somebody can give a figure for. */
  rows: Row[];
  /** A sum of the rows. */
  total?: Row | undefined;
  /** What was planned for the teams together. Without it the plan is `capacity`. */
  plan?: Row | undefined;
  /** One row per team. Otherwise the table has what was produced and what was planned. */
  teams: boolean;
}
/** The first table with figures. */
export function sheetOf(report: Report): Sheet | undefined {
  for (const block of report.blocks) {
    if (block.kind !== "table") continue;
    const all = block.rows.slice(1).flatMap(({ cells: [label, value] }) => {
      const row = { name: label?.text.trim() ?? "", text: value?.text.trim() ?? "" };
      return value && (row.name || row.text) ? [{ ...row, place: value.id }] : [];
    });
    const measures = all.filter(({ name }) => name === "Produced" || name === "Planned");
    if (measures.some(({ name }) => name === "Produced")) return { rows: measures, teams: false };
    const total = all.find(({ name }) => name === "Total");
    const plan = measures[0];
    const rows = all.filter((row) => row !== total && row !== plan);
    if (rows.length) return { rows, total, plan, teams: true };
  }
  return undefined;
}

/** Every row with a figure that somebody can give. */
export const givenRows = ({ rows, plan }: Sheet): Row[] => (plan ? [...rows, plan] : rows);

export type Named = ReadonlyMap<string, number>;

export interface Facts {
  /** Named output in table order, for the shift graphics. */
  teams: ReadonlyMap<string, number>;
  total: number;
  plan: number;
  reserve: number;
  /** Percent of the plan. */
  share: number;
  /** The teams with the most units. Several when they are level. */
  leaders: string[];
  most: number;
}
function facts(teams: ReadonlyMap<string, number>, total: number, plan: number): Facts {
  const most = Math.max(0, ...teams.values());
  const leaders = [...teams].filter(([, value]) => value === most).map(([name]) => name);
  const share = Math.round((total / plan) * 1000) / 10;
  return { teams, total, plan, reserve: plan - total, share, leaders, most };
}
/** What follows from the table and the named figures, or the row that holds no figure to calculate with. */
export function work(sheet: Sheet, named: Named = new Map()): Facts | { bad: Row } {
  const { teams, plan } = sheet;
  const values = new Map<string, number>();
  let total = 0;
  for (const row of givenRows(sheet)) {
    const value = named.get(row.name) ?? wholeNumber(row.text.replace(/\s*units?$/i, ""));
    if (value === undefined || (row.name === "Planned" && !value)) return { bad: row };
    values.set(row.name, value);
    if (row !== plan) total += value;
  }
  const planned = values.get("Planned") ?? capacity;
  if (plan) values.delete("Planned");
  return teams
    ? facts(values, total, planned)
    : facts(new Map(), values.get("Produced") ?? 0, planned);
}

const units = (n: number) => `${formatter.count(n)} unit${n === 1 ? "" : "s"}`;
/** The sentences the example reports use for these facts. */
export function statements({ leaders, most, share, reserve }: Facts) {
  return {
    ranking: `${formatter.list(leaders)} led the shift with ${units(most)}${leaders.length > 1 ? " each" : ""}.`,
    usage: `The shift used ${formatter.count(share)}% of planned capacity.`,
    recommendation:
      reserve > 0
        ? `Keep ${units(reserve)} of capacity in reserve.`
        : reserve
          ? `The shift went ${units(-reserve)} over the plan, so nothing is left in reserve.`
          : "The shift used up the plan, so nothing is left in reserve.",
  };
}
/** What does not follow from the table as it stands. Nothing, where the table cannot be calculated with. */
export function unfit(report: Report): Correction[] {
  const sheet = sheetOf(report);
  const now = sheet && work(sheet);
  return !now || "bad" in now ? [] : inLine(report, sheet, new Map(), now);
}
/** Whether a total or a sentence says what the table gives. One in other words is for its author to judge. */
export function holds(
  report: Report,
  { range, text }: Pick<ClaimPlace, "range" | "text">,
): boolean {
  const sheet = sheetOf(report);
  const now = sheet && work(sheet);
  if (!now || "bad" in now) return false;
  return range.id === sheet.total?.place
    ? wholeNumber(text) === now.total
    : Object.values(statements(now)).includes(text);
}
export const STATEMENTS = ["ranking", "usage", "recommendation"] as const;
export type Statement = (typeof STATEMENTS)[number];

const number = "\\d[\\d,]*(?:\\.\\d+)?";
function patterns(rows: readonly Row[]): Record<Statement, RegExp> {
  const names = [...Object.keys(counts), ...rows.map(({ name }) => name)]
    .filter(Boolean)
    .map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const team = `(?:${names.join("|")})`;
  return {
    ranking: new RegExp(
      `${team}(?:(?:, and |, | and )${team})* led the shift with ${number} units?(?: each)?\\.`,
    ),
    usage: new RegExp(`The shift used ${number}% of planned capacity\\.`),
    recommendation: new RegExp(
      `Keep ${number} units? of capacity in reserve\\.|The shift (?:went ${number} units? over|used up) the plan, so nothing is left in reserve\\.`,
    ),
  };
}

export interface Edit {
  place: string;
  before: string;
  after: string;
}
/** Compare only the changed words, both when placing an edit and when deferring its reminder. */
export function changedWords(draft: Report, edits: readonly Edit[]) {
  if (edits.some(({ place, before }) => contentAt(draft, place)?.text !== before)) return undefined;
  const report = workbookTable(draft)
    ? workbookEdit(draft, Object.fromEntries(edits.map(({ place, after }) => [place, after])))
    : replace(
        draft,
        edits.map(({ place, before, after }) => ({
          range: { id: place, from: 0, to: before.length },
          before,
          after,
        })),
      )?.report;
  return report && { report, edits: compareReports(draft, report) };
}

export interface Correction {
  about: "figures" | Statement;
  edits: Edit[];
}
/** What brings a report in line with these facts: first its table, then the sentences that state them. A sentence
 * the author wrote in other words, and what stands around one of these, stays. */
export function inLine(report: Report, sheet: Sheet, named: Named, now: Facts): Correction[] {
  const edit = (place: string, change: (text: string) => string): Edit[] => {
    const before = contentAt(report, place)?.text ?? "";
    const after = change(before);
    return before === after ? [] : [{ place, before, after }];
  };
  const figure = (place: string, value: number) =>
    edit(place, (text) => {
      const found = text.match(/\d[\d.,]*/)?.[0];
      if (found && wholeNumber(found) === value) return text;
      return found ? text.replace(found, formatter.count(value)) : formatter.count(value);
    });
  const { rows, total } = sheet;
  const known = patterns(rows);
  const said = statements(now);
  const given = ({ name, place }: Row) => {
    const value = named.get(name);
    return value === undefined ? [] : figure(place, value);
  };
  const corrections: Correction[] = [
    {
      about: "figures",
      edits: [
        ...rows.flatMap(given),
        ...(total ? figure(total.place, now.total) : []),
        ...(sheet.plan ? given(sheet.plan) : []),
      ],
    },
    ...STATEMENTS.map((key) => ({
      about: key,
      edits: report.blocks.flatMap((block) =>
        block.kind === "table" || (key === "ranking" && !sheet.teams)
          ? []
          : edit(block.id, (text) => text.replace(known[key], () => said[key])),
      ),
    })),
  ];
  return corrections.filter(({ edits }) => edits.length > 0);
}

export const sentencesOf = (text: string): string[] =>
  text.split(/(?<=[.!?])\s+/).map((sentence) => sentence.trim());
/** The words behind a warning in the chat or the question before sending. Keep the rest of the paragraph out. */
export function discrepancies(report: Report) {
  const corrections = unfit(report);
  const sentences = corrections.flatMap(({ about, edits }) =>
    about === "figures"
      ? []
      : edits.flatMap(({ before, after }) => {
          const kept = sentencesOf(after);
          // A second copy elsewhere in the paragraph cannot answer for this sentence.
          return sentencesOf(before).filter((text, index) => text !== kept[index]);
        }),
  );
  return { total: corrections.some(({ about }) => about === "figures"), sentences };
}

/** Every other sentence with a team or a figure. Nobody but its author can judge that. */
export function inOtherWords(report: Report): string[] {
  const { rows, teams } = sheetOf(report) ?? { rows: [], teams: false };
  const known = patterns(rows);
  const names = teams ? rows.map(({ name }) => name) : [];
  const isAbout = (sentence: string) =>
    /\d/.test(sentence) || sentence.match(/\p{L}+/gu)?.some((word) => names.includes(word));
  return report.blocks.flatMap((block) => {
    if (block.kind === "table") return [];
    const own = STATEMENTS.reduce((text, key) => text.replace(known[key], ""), block.text);
    return sentencesOf(own).filter(isAbout);
  });
}

const produced = Object.values(counts).reduce((a, b) => a + b);
export const original = facts(new Map(Object.entries(counts)), produced, capacity);
