/* oxlint-disable unicorn/consistent-function-scoping -- the parts draw with the binding's primitives, and the rule does not see a use in a tag name */
import { conflicts, presentationOf, workbookTable } from "@keel-kit/documents";
import { type UiRegistry, uiWord } from "@keel-kit/ui-contracts";
import { type ReactElement, useRef, useState } from "react";
import { openChanges } from "./change-list.ts";
import { changes, type ReportPrimitives, useReport, type VersionProps } from "./changes.tsx";
import { claimsOf } from "./claims.ts";
import { type ComparisonProps, comparison } from "./comparison.tsx";
import { word } from "./copy.ts";
import { createDraft } from "./draft.ts";
import { type HistoryParts, historyParts } from "./history.tsx";
import type { ReportAdapters } from "./index.ts";
import { parts, type ReportParts } from "./parts.tsx";
import { type PersistedReportProps, persisted } from "./persisted.tsx";
import { resolveView } from "./projection.ts";
import { createReport, type OpenReport, type ReportHost } from "./report.ts";
import { useReview } from "./review.ts";

export interface ReportUi extends ReportParts, HistoryParts {
  /** The same report for every caller with this store and document, on screen or not. */
  openReport: (host: ReportHost, documentId: string) => OpenReport;
  /** The parts in one simple arrangement: a line with the state, the text, and sheets for the rest. */
  PersistedReport: (props: PersistedReportProps) => ReactElement;
  /** What the parts beside a `PersistedReport` with these props need to show the same version. Nothing until it is
   * loaded. */
  usePlace: (props: PersistedReportProps | undefined) => VersionProps | undefined;
  Comparison: (props: ComparisonProps) => ReactElement;
}
/** What the person closed. It stays closed until other numbers change. */
const known = new WeakMap<OpenReport, Set<string>>();

export interface PanelProps extends VersionProps {
  readOnly: boolean;
  header: boolean;
}

export function createReportUi<R extends UiRegistry>(
  ui: ReportPrimitives<R>,
  adapters: ReportAdapters,
): ReportUi {
  const { ids, hold } = adapters;
  const { Comparison, Rendition } = comparison(ui, adapters);
  const change = changes(ui);
  const all = parts(ui, adapters, Comparison, change);
  const history = historyParts(ui, Comparison, all, change, adapters.Export);
  const { ReportText } = all;
  const { ReportStatus, ReportLayers } = history;
  const reports = new WeakMap<ReportHost["documents"], Map<string, OpenReport>>();
  function openReport(host: ReportHost, documentId: string) {
    const byId = reports.get(host.documents) ?? new Map<string, OpenReport>();
    const report =
      byId.get(documentId) ??
      createReport(
        createDraft(documentId, host.documents, ids, hold, host.unsaved),
        host,
        documentId,
        ids,
      );
    byId.set(documentId, report);
    reports.set(host.documents, byId);
    return report;
  }

  /** Places that nobody looked at since the numbers behind them changed. */
  function UnfitNotice({
    report,
    view,
    readOnly = false,
    onSettle,
    isCorrecting,
  }: Omit<VersionProps, "onView"> &
    Pick<PersistedReportProps, "isCorrecting"> & { onSettle: () => void }) {
    const { state: now, changes: listed, pending, failure } = useReport(report);
    const review = useReview(report);
    const say = change.useSay();
    const [, close] = useState(0);
    // An app can settle places with the same write that touched them, so a notice waits for the answer to it.
    const stored = useRef(now);
    if (!pending || failure || !stored.current) stored.current = now;
    const state = stored.current;
    const version = state && resolveView(state, view);
    if (!version) return null;
    const { saved } = version;
    // A suggestion that still waits is announced as one, and accepting it settles this.
    const waiting = new Set(openChanges(listed).map((c) => c.id));
    const issues = saved?.conflicts ?? conflicts(state).filter((id) => !waiting.has(id));
    const seen = known.get(report) ?? new Set<string>();
    known.set(report, seen);
    const claims = claimsOf(state, version, issues).filter(
      ({ readings, ranges }) =>
        !readings.every((read) => seen.has(read)) && (saved || !isCorrecting?.(ranges)),
    );
    const rows = review.rows(claims, version.report);
    const answered = rows.find((row) => row.last && row.done);
    const remaining = rows.filter((row) => !row.done);
    const row = answered ?? remaining[0];
    if (!row) return null;
    const { key, ranges, message, question, confirm, undo } = row;
    const act = (action: typeof confirm) => {
      onSettle();
      void action().then((answer) => {
        if (!answer.ok) say?.(answer.reason);
      });
    };
    return (
      <ui.Notice
        key={key}
        placement="page"
        tone={answered ? "success" : "warning"}
        title={
          answered
            ? word("confirmed")
            : remaining.length > 1
              ? word("blockedSeveral", { n: remaining.length })
              : word("blocked")
        }
        message={{ data: "\n" + message.data }}
        dismissible
        onDismiss={() => {
          if (answered) return review.next();
          for (const read of question.flatMap(({ readings }) => readings)) seen.add(read);
          close((n) => n + 1);
        }}
        {...(!saved &&
          !readOnly &&
          (answered
            ? {
                ...(undo && { other: { label: uiWord("undo"), onPress: () => act(undo) } }),
                action: {
                  label: remaining.length ? word("nextCheck") : uiWord("close"),
                  onPress: review.next,
                },
              }
            : {
                ...(ranges.length > 0 && {
                  other: { label: word("showPlace"), onPress: () => void report.show(ranges) },
                }),
                action: {
                  label: word(question.length > 1 ? "fitAll" : "fits"),
                  onPress: () => act(confirm),
                },
              }))}
      />
    );
  }
  function Panel({ header, ...props }: PanelProps) {
    const { report, view, onView, onSource } = props;
    const { state } = useReport(report);
    const version = state && resolveView(state, view);
    if (!state || !version) return <ui.Text text={word("missing")} />;
    const title = { data: version.copy?.rendition.title ?? state.title };
    return (
      <ui.Stack gap={3}>
        {header && (
          <ui.Bar edge="top" title={title}>
            <ReportStatus {...props} />
          </ui.Bar>
        )}
        <ui.Inset space={3} readable={!presentationOf(version.report)}>
          {view.pane === "preview" &&
          !workbookTable(version.report) &&
          !presentationOf(version.report) ? (
            <Rendition title={title} report={version.report} view={view} onView={onView} />
          ) : (
            <ReportText
              report={report}
              view={view}
              onView={onView}
              readOnly={props.readOnly}
              {...(onSource && { onSource })}
            />
          )}
        </ui.Inset>
        <ReportLayers {...props} />
      </ui.Stack>
    );
  }
  return {
    ...all,
    ...history,
    Comparison,
    openReport,
    ...persisted(ui, {
      openReport,
      Panel,
      UnfitNotice,
      ReportProblem: all.ReportProblem,
      useSay: change.useSay,
    }),
  };
}
