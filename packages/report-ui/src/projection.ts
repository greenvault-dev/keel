import type { Label } from "@keel-kit/copy";
import {
  type ApprovedCopy,
  contentAt,
  type DocumentState,
  editingSuggestion,
  type Projection,
  projectChange,
  type Report,
  type ReportView,
  type Revision,
  revisionNumber,
  type TextRange,
} from "@keel-kit/documents";
import type { PreviewSection } from "@keel-kit/ui-contracts";
import { word } from "./copy.ts";

function suggestion(state: DocumentState, view: ReportView): Projection | null | undefined {
  if (view.revisionId || view.mode !== "reviewing") return undefined;
  const group = editingSuggestion(state)?.groups[0];
  if (!group) return undefined;
  const result = projectChange(state, group.id);
  return result.ok ? result.value : null;
}

interface Version {
  saved?: Revision;
  copy?: ApprovedCopy;
  report: Report;
}

/** Never silently substitute a draft, revision or other approved copy for the requested one. */
export function resolveVersion(
  state: DocumentState,
  revisionId: string | null,
  approvedId?: string,
): Version | undefined {
  if (revisionId === null) return approvedId === undefined ? { report: state.draft } : undefined;
  const saved = state.revisions.find((r) => r.id === revisionId);
  if (!saved) return undefined;
  if (approvedId === undefined) return { saved, report: saved.report };
  const copy = state.approved.find((c) => c.id === approvedId && c.revisionId === revisionId);
  return copy ? { saved, copy, report: copy.report } : undefined;
}

export function versionLabel(state: DocumentState, revisionId: string, approvedId?: string): Label {
  const name =
    approvedId === undefined
      ? "revision"
      : approvedId === state.approved.at(-1)?.id
        ? "approved"
        : "superseded";
  return word(name, { n: revisionNumber(state, revisionId) });
}

export function resolveView(
  state: DocumentState,
  view: ReportView,
): (Version & { projection: Projection | null | undefined }) | undefined {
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
