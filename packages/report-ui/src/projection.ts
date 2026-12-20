import {
  contentAt,
  type DocumentState,
  editingSuggestion,
  type Projection,
  projectChange,
  type Report,
  type ReportView,
  type TextRange,
} from "@keel-kit/documents";
import type { PreviewSection } from "@keel-kit/ui-contracts";

export function suggestion(state: DocumentState, view: ReportView): Projection | null | undefined {
  if (view.revisionId || view.mode !== "reviewing") return undefined;
  const group = editingSuggestion(state)?.groups[0];
  if (!group) return undefined;
  const result = projectChange(state, group.id);
  return result.ok ? result.value : null;
}

export function visibleReport(state: DocumentState, view: ReportView): Report {
  if (view.revisionId) {
    const saved = state.revisions.find((r) => r.id === view.revisionId);
    const copy = view.approvedId
      ? state.approved.find((c) => c.id === view.approvedId && c.revisionId === saved?.id)
      : undefined;
    if (!saved || (view.approvedId && !copy)) throw new Error("Missing version");
    return copy?.report ?? saved.report;
  }
  return suggestion(state, view)?.report ?? state.draft;
}

export function sections(report: Report, filter: string): PreviewSection[] {
  const query = filter.trim().toLowerCase();
  return report.blocks.map((b) =>
    b.kind === "table"
      ? {
          kind: "table",
          rows: b.rows
            .map((row) => row.cells.map((c) => c.text))
            .filter(
              (row, i) => i === 0 || row.some((value) => value.toLowerCase().includes(query)),
            ),
        }
      : { kind: b.kind, text: b.text },
  );
}
export function excerpt(report: Report, r: TextRange): string {
  return contentAt(report, r.id)?.text.slice(r.from, r.to) ?? "";
}
