import {
  audienceSlide,
  contentAt,
  type DocumentState,
  type DocumentVersion,
  editingSuggestion,
  numericColumn,
  type Projection,
  presentationOf,
  projectChange,
  type Report,
  type ReportView,
  resolveVersion,
  slideFieldId,
  type TextRange,
  visibleSlides,
} from "@keel-kit/documents";
import type { PreviewSection } from "@keel-kit/ui-contracts";

function suggestion(state: DocumentState, view: ReportView): Projection | null | undefined {
  if (view.revisionId || view.mode !== "reviewing") return undefined;
  const group = editingSuggestion(state)?.groups[0];
  if (!group) return undefined;
  const result = projectChange(state, group.id);
  return result.ok ? result.value : null;
}

export function resolveView(
  state: DocumentState,
  view: ReportView,
): (DocumentVersion & { projection: Projection | null | undefined }) | undefined {
  const version = resolveVersion(state, view.revisionId ?? null, view.approvedId);
  if (!version) return undefined;
  const projection = suggestion(state, view);
  return { ...version, projection, report: projection?.report ?? version.report };
}

export function visibleReport(state: DocumentState, view: ReportView): Report {
  const version = resolveView(state, view);
  if (!version) throw new Error("Missing version");
  return version.report;
}

/** Shared by the preview and its plain text fallback. Neither can include speaker notes. */
export function filtered(report: Report, filter: string): Report {
  const deck = presentationOf(report);
  if (deck)
    return {
      blocks: visibleSlides(deck.slides)
        .map(audienceSlide)
        .flatMap<Report["blocks"][number]>(({ id, title, body }) => [
          { id: slideFieldId(id, "title"), kind: "heading", text: title, marks: [] },
          { id: slideFieldId(id, "body"), kind: "paragraph", text: body, marks: [] },
        ]),
    };
  const query = filter.trim().toLowerCase();
  if (!query) return report;
  const found = (text: string) => text.toLowerCase().includes(query);
  return {
    blocks: report.blocks.map((b) =>
      b.kind === "table"
        ? { ...b, rows: b.rows.filter((row, i) => !i || row.cells.some((c) => found(c.text))) }
        : b,
    ),
  };
}
export function sections(report: Report, filter: string): PreviewSection[] {
  return filtered(report, filter).blocks.map((b, i) => {
    if (b.kind !== "table") return { kind: b.kind, text: b.text };
    // Which columns hold numbers does not depend on the rows that are shown.
    const whole = report.blocks[i];
    return {
      kind: "table",
      rows: b.rows.map((row) => row.cells.map((c) => c.text)),
      numeric: (b.rows[0]?.cells ?? []).flatMap((_, j) =>
        whole?.kind === "table" && numericColumn(whole, j) ? [j] : [],
      ),
    };
  });
}
export function excerpt(report: Report, r: TextRange): string {
  return contentAt(report, r.id)?.text.slice(r.from, r.to) ?? "";
}
