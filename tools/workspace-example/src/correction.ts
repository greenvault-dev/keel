import { jsonEqual } from "@keel-kit/base";
import {
  calculateWorkbook,
  contentAt,
  placesOf,
  presentationOf,
  type RefreshPlace,
  type Replacement,
  type Report,
  replace,
  type SlideGraphic,
  slideFieldId,
  workbookRange,
} from "@keel-kit/documents";
import {
  counts,
  type Facts,
  formatter,
  STATEMENTS,
  sheetOf,
  statements,
  wholeNumber,
  work,
} from "./figures.ts";
import { shiftBriefing } from "./presentation.ts";

/** The shift example links only team output. A changed label must never redirect a link. */
export function teamCounts(
  book: Report,
  cells: readonly string[],
): Map<string, number> | undefined {
  const wb = calculateWorkbook(book);
  const chart = wb?.layout.chart;
  if (!wb || !chart || !cells.length) return undefined;
  const values = workbookRange(wb, chart.values);
  const labels = workbookRange(wb, chart.labels);
  const teams = Object.keys(counts);
  const named = new Map<string, number>();
  for (const address of cells) {
    const index = values.indexOf(address);
    const team = teams[index];
    const label = labels[index];
    const value = wb.cells.get(address)?.value;
    if (
      !team ||
      !label ||
      wb.cells.get(label)?.value !== team ||
      named.has(team) ||
      typeof value !== "number" ||
      wholeNumber(String(value)) !== value
    )
      return undefined;
    named.set(team, value);
  }
  return named;
}

/** Insert only the selected cells. Updating the total and dependent prose is a separate choice. */
export function insertCounts(
  book: Report,
  cells: readonly string[],
  target: Report,
): Report | undefined {
  const sheet = sheetOf(target);
  const named = teamCounts(book, cells);
  if (!sheet?.teams || !named) return undefined;
  const edits: Replacement[] = [];
  for (const [team, value] of named) {
    const [row, duplicate] = sheet.rows.filter(({ name }) => name === team);
    if (!row || duplicate) return undefined;
    const before = contentAt(target, row.place)?.text;
    if (before === undefined || wholeNumber(before.trim()) === undefined) return undefined;
    if (wholeNumber(before.trim()) === value) continue;
    edits.push({
      range: { id: row.place, from: 0, to: before.length },
      before,
      after: formatter.count(value),
    });
  }
  return edits.length ? replace(target, edits)?.report : target;
}

function series({ kind, points }: SlideGraphic) {
  return points.map(({ label, value }) => `${label} ${formatter.count(value)}`).join(", ") || kind;
}

/** Resolve one selection against one draft. Previous workbook revisions identify generated
 * wording even after restoring the workbook, or when only part of an earlier refresh was used. */
export function projectCorrection(
  baseline: Report,
  book: Report,
  cells: readonly string[],
  target: Report,
  original: Report,
  selected: readonly string[] = [],
  priorBooks: readonly Report[] = [],
  beforeInsert?: Report,
): { places: RefreshPlace[]; report: Report } | undefined {
  const deck = presentationOf(target);
  const sheet = sheetOf(deck ? original : target);
  const source = sheetOf(original);
  const named = teamCounts(book, cells);
  const initial = teamCounts(baseline, cells);
  if (!sheet?.teams || !source?.teams || !named || !initial) return undefined;
  for (const name of named.keys()) {
    const [row, duplicate] = sheet.rows.filter((r) => r.name === name);
    if (!row || duplicate || !source.rows.some((r) => r.name === name && r.place === row.place))
      return undefined;
  }

  const next = work(sheet, named);
  const first = work(sheet, initial);
  if ("bad" in next || "bad" in first) return undefined;
  const earlier: Facts[] = [first];
  const saved = work(source);
  if (!("bad" in saved)) earlier.push(saved);
  // Insertion updates the selected cells alone. The total and sentences may still be
  // those of the previous report. Decks start from the actual report revision they used.
  if (!deck && beforeInsert) {
    const old = sheetOf(beforeInsert);
    const previous = old?.teams && work(old);
    if (previous && !("bad" in previous)) earlier.push(previous);
  }
  for (const prior of priorBooks) {
    const values = teamCounts(prior, cells);
    const facts = values && work(sheet, values);
    if (facts && !("bad" in facts)) earlier.push(facts);
  }

  const places: RefreshPlace[] = [];
  const edits: Replacement[] = [];
  const picked = new Set(selected);
  const graphics = new Map<string, SlideGraphic>();
  // Only a unique generated phrase can move. A cue or other surrounding words stay in place.
  function text(
    group: string,
    id: string,
    kind: RefreshPlace["kind"],
    after: string,
    known: string[],
    label?: string,
  ) {
    const current = contentAt(target, id)?.text;
    if (current === undefined || current === after) return;
    const numeric = kind === "value" || kind === "total";
    const matches = [...new Set([after, ...known])].flatMap((before) =>
      (numeric
        ? wholeNumber(current.trim()) === wholeNumber(before)
          ? [0]
          : []
        : placesOf(current, before).filter((from) => {
            // Avoid changing a quotation or treating the second name of a tie as a sole leader.
            const prefix = current.slice(0, from);
            const suffix = current.slice(from + before.length);
            return (
              (!prefix.trim() || /[.!?\n]\s*$/u.test(prefix)) &&
              (!suffix.trim() || /^\s*[—\n]/u.test(suffix) || /[.!?]$/u.test(before))
            );
          })
      ).map((from) => ({ before, from })),
    );
    const match = matches.length === 1 ? matches[0] : undefined;
    if (match?.before === after || (!match && known[0] === after && !matches.length)) return;
    const before = match && !numeric ? match.before : current;
    const display = (s: string) => (label ? label + " · " + s : s);
    places.push({
      id,
      group,
      kind,
      before: display(before),
      after: display(after),
      ...(!match && { manual: true }),
    });
    if (match && picked.has(id)) {
      const { from } = match;
      edits.push({ range: { id, from, to: from + before.length }, before, after });
    }
  }

  if (deck) {
    const current = shiftBriefing(next).slides;
    const previous = earlier.map((facts) => shiftBriefing(facts).slides);
    for (const [index, slide] of deck.slides.entries()) {
      const group = "Slide " + (index + 1);
      const refreshed = current.find((s) => s.id === slide.id);
      if (!refreshed) continue;
      const old = previous.flatMap((slides) => slides.filter((s) => s.id === slide.id));
      for (const field of ["title", "body", "notes"] as const) {
        text(
          group,
          slideFieldId(slide.id, field),
          field,
          refreshed[field],
          old.map((s) => s[field]),
        );
      }
      if (jsonEqual(slide.graphic, refreshed.graphic)) continue;
      const id = "graphic:" + slide.id;
      const manual = !old.some((s) => jsonEqual(s.graphic, slide.graphic));
      if (manual && jsonEqual(old[0]?.graphic, refreshed.graphic)) continue;
      places.push({
        id,
        group,
        kind: "graphic",
        before: series(slide.graphic),
        after: series(refreshed.graphic),
        ...(manual && { manual: true }),
      });
      if (!manual && picked.has(id)) graphics.set(slide.id, refreshed.graphic);
    }
  } else {
    for (const { name, place } of sheet.rows) {
      const value = named.get(name);
      if (value !== undefined)
        text(
          "Report",
          place,
          "value",
          formatter.count(value),
          earlier.map((f) => formatter.count(f.teams.get(name) ?? value)),
          name,
        );
    }
    if (sheet.total)
      text(
        "Report",
        sheet.total.place,
        "total",
        formatter.count(next.total),
        earlier.map((f) => formatter.count(f.total)),
      );
    const words = statements(next);
    const previous = earlier.map(statements);
    for (const field of STATEMENTS) {
      text(
        "Report",
        field,
        "prose",
        words[field],
        previous.map((s) => s[field]),
      );
    }
  }
  if (!edits.length && !graphics.size) return { places, report: target };
  const report = replace(target, edits)?.report;
  if (!report) return undefined;
  for (const block of report.blocks) {
    if (block.kind !== "heading" || !block.slide) continue;
    const graphic = graphics.get(block.slide.id);
    if (graphic) block.slide.graphic = graphic;
  }
  return { places, report };
}
