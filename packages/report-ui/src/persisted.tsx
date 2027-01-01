/* oxlint-disable unicorn/consistent-function-scoping -- the parts draw with the binding's primitives, and the rule does not see a use in a tag name */
import { jsonEqual } from "@keel-kit/base";
import type { Label } from "@keel-kit/copy";
import {
  type Report,
  type ReportView,
  type ResumeKey,
  resumeKey,
  type TextRange,
} from "@keel-kit/documents";
import { type PageProps, type UiRegistry, uiWord } from "@keel-kit/ui-contracts";
import {
  type ReactElement,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { type ReportPrimitives, type Say, useReport, type VersionProps } from "./changes.tsx";
import { word } from "./copy.ts";
import type { PanelProps, ReportUi } from "./panel.tsx";
import type { OpenReport, ReportHost } from "./report.ts";
import { caretOf, checkedView, createReadingCache, type Reading, versionExists } from "./resume.ts";
import { showDraft, useWay } from "./shown.ts";
import { comparisonStart, listedRevisions, versionLabel } from "./versions.ts";

/** A router can supply its active view and share it with another pane. */
export interface ReportScope {
  entry: ResumeKey;
  reading: Reading;
  pane?: ReportView["pane"];
  approved?: string;
  /** Open the comparison with the draft. A new object opens it again. */
  compare?: boolean | object;
  /** Open this change. A new object opens it again. */
  review?: { changeId: string };
  /** The reading of the same version in the place that was on screen before, such as another task with this report.
   * Its scroll position, selection and mode go on here, instead of the ones that were kept for this place. */
  carry?: Reading;
  focus: boolean;
  onReady(view?: ReportView): void;
  onView(view: ReportView): void;
}

export interface PersistedReportProps extends Pick<PageProps<ReactNode>, "landmark"> {
  host: ReportHost;
  documentId: string;
  readOnly?: boolean;
  scope?: ReportScope;
  onSource?: VersionProps["onSource"];
  revisionLink?: VersionProps["revisionLink"];
  resultName?: VersionProps["resultName"];
  /** Defer the draft notice for a place while a task is about to correct it. Approval still requires review. */
  isCorrecting?: (ranges: readonly TextRange[]) => boolean;
  /** Show the line with the title, the state and the main action. Turn it off where the header of a pane shows
   * `ReportStatus`. Default true. */
  header?: boolean;
  /** Your own arrangement of the parts in place of the usual one. Loading, a missing version, the reading position
   * and what could not be saved stay taken care of. Place `ReportLayers` too, or show `layer` yourself. */
  children?: (place: VersionProps) => ReactNode;
}
/** The version a report shows that has no scope, for every part beside it. */
function createStandalone() {
  const views = new WeakMap<OpenReport, ReportView>();
  const listeners = new Set<() => void>();
  return {
    get: (report: OpenReport) => views.get(report),
    set(report: OpenReport, view?: ReportView) {
      if (view) views.set(report, view);
      else views.delete(report);
      for (const cb of listeners) cb();
    },
    subscribe(this: void, cb: () => void) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
  };
}
/** What every part of a report needs to show the same version. */
const placeOf = (
  {
    readOnly = false,
    onSource,
    revisionLink,
    resultName,
  }: {
    [K in "readOnly" | "onSource" | "revisionLink" | "resultName"]?:
      | PersistedReportProps[K]
      | undefined;
  },
  report: OpenReport,
  view: ReportView,
  onView: VersionProps["onView"],
): Omit<PanelProps, "header"> => ({
  report,
  view,
  onView,
  readOnly,
  ...(onSource && { onSource }),
  ...(revisionLink && { revisionLink }),
  ...(resultName && { resultName }),
});
/** A reading that goes on where the same version stood on screen a moment ago. */
function carried(own: ReportView, last: ReportView | undefined): ReportView {
  if (!last) return { ...own };
  const {
    selection: _s,
    cells: _cells,
    slideId: _id,
    slideView: _view,
    reportScroll: _r,
    generation: _g,
    ...rest
  } = own;
  const { selection, cells, slideId, slideView, reportScroll, generation, mode } = last;
  return {
    ...rest,
    mode,
    ...(selection && { selection }),
    ...(cells && { cells }),
    ...(slideId && { slideId }),
    ...(slideView && { slideView }),
    ...(reportScroll && { reportScroll }),
    ...(generation !== undefined && { generation }),
  };
}
/** Gives the keys to the text, with the caret behind this range or where it was before. A button of a notice calls
 * it first. Once the notice is gone the text may have the focus back, with all of a cell still selected. */
type Seat = (range?: TextRange) => void;
/** The draft as this window showed it last, or as it was when a saved version was opened before it. */
const drafts = new WeakMap<OpenReport, Report>();
const idle = () => () => {};
const empty = () => undefined;

export function persisted<R extends UiRegistry>(
  ui: ReportPrimitives<R>,
  {
    openReport,
    Panel,
    UnfitNotice,
    ReportProblem,
    useSay,
  }: Pick<ReportUi, "openReport" | "ReportProblem"> & {
    Panel: (props: PanelProps) => ReactElement;
    UnfitNotice: (
      props: Omit<VersionProps, "onView"> &
        Pick<PersistedReportProps, "isCorrecting"> & { onSettle: Seat },
    ) => ReactElement | null;
    useSay: () => Say | undefined;
  },
): Pick<ReportUi, "PersistedReport" | "usePlace"> {
  const readingFor = createReadingCache();
  const standalone = createStandalone();
  const useTouch = ui.useTouch ?? (() => false);
  /** Tells what someone else did to the draft, until the person has looked. */
  function NewsNotice({
    report,
    readOnly,
    seat,
  }: Pick<VersionProps, "report" | "readOnly"> & { seat: Seat }) {
    const { news } = useReport(report);
    const say = useSay();
    if (!news) return null;
    const { id, places, detached, undo } = news;
    const undoable = undo && !readOnly;
    const show = {
      label: word("showPlace"),
      onPress: () =>
        void report.show(id).then(() => {
          seat(places[0]);
          // Whoever looked first can still take it back.
          if (!undoable) report.dismissNews();
        }),
    };
    const back = {
      label: uiWord("undo"),
      onPress() {
        seat();
        void undo?.().then((answer) => {
          if (!answer.ok) say?.(answer.reason);
        });
      },
    };
    return (
      <ui.Notice
        placement="page"
        tone="info"
        {...(detached.length
          ? { title: word("news"), message: word("newsLoose", { n: detached.length }) }
          : { message: word("news") })}
        {...(places.length > 0 && (undoable ? { other: show } : { action: show }))}
        {...(undoable && { action: back })}
        dismissible
        onDismiss={report.dismissNews}
      />
    );
  }
  /** Tells, over a saved version, that the draft goes on elsewhere. What it was is told in the draft. */
  function DraftNotice({ report }: Pick<VersionProps, "report">) {
    const { state } = useReport(report);
    const touch = useTouch();
    const [, close] = useState(0);
    const focused = useRef<HTMLElement>(undefined);
    if (!state) return null;
    const known = drafts.get(report) ?? state.draft;
    drafts.set(report, known);
    if (known === state.draft || jsonEqual(known, state.draft)) return null;
    return (
      <div
        role="presentation"
        style={{ display: "contents" }}
        onFocus={(e) => {
          focused.current = e.target;
        }}
      >
        <ui.Notice
          placement="page"
          tone="info"
          message={word("draftNews")}
          action={{
            label: word("openDraft"),
            onPress() {
              // Focus in a notice that goes away returns to where it came from, and the draft would not get it.
              focused.current?.blur();
              showDraft(report, !touch);
            },
          }}
          dismissible
          onDismiss={() => {
            drafts.set(report, state.draft);
            close((n) => n + 1);
          }}
        />
      </div>
    );
  }
  /** Where a report is read: which version, from which position, and how to go to another one. */
  function useReading(props: PersistedReportProps | undefined) {
    const { host, documentId, scope } = props ?? {};
    const report = host && documentId !== undefined ? openReport(host, documentId) : undefined;
    const current = () => (report && !scope ? standalone.get(report) : undefined);
    const request = useSyncExternalStore(standalone.subscribe, current, current);
    const entry = scope?.entry ?? {
      taskId: null,
      documentId: documentId ?? "",
      revisionId: request?.revisionId ?? null,
    };
    const reading = scope?.reading ?? (host && readingFor(host.resume, entry));
    const position = useSyncExternalStore(
      reading?.subscribe ?? idle,
      reading?.get ?? empty,
      reading?.get ?? empty,
    );
    const pane = scope?.pane ?? position?.pane ?? "report";
    const approved = scope?.pane ? scope.approved : position?.approvedId;
    let view: ReportView | undefined;
    if (position) {
      const { approvedId: _, focus, ...rest } = position;
      view = {
        ...rest,
        pane,
        ...(approved && { approvedId: approved }),
        ...(focus && (!scope || scope.focus) && { focus }),
      };
    }
    function navigate(next: ReportView) {
      const latest = report?.draft.get().state;
      if (!entry.revisionId && latest && next.selection !== position?.selection)
        next = { ...next, generation: latest.generation };
      if (scope) scope.onView(next);
      else if (report && (next.revisionId ?? null) !== entry.revisionId)
        standalone.set(report, next);
      else reading?.update(next);
    }
    useWay(report, view, navigate);
    return { report, request, entry, reading, position, pane, approved, view, navigate };
  }
  type Place = ReturnType<typeof useReading> & { report: OpenReport; reading: Reading };
  function Bound({
    readOnly = false,
    scope,
    landmark = "main",
    header = true,
    children,
    onSource,
    revisionLink,
    resultName,
    isCorrecting,
    place,
  }: PersistedReportProps & { place: Place }) {
    const { report, reading, position, pane, approved, view, navigate, request } = place;
    const { revisionId } = place.entry;
    const [ready, setReady] = useState(false);
    const [attempt, retryLoad] = useState(0);
    const [moved, warn] = useState(false);
    const [missed, miss] = useState<Label>();
    const { draft } = report;
    const lost = useSyncExternalStore(reading.subscribe, reading.error, reading.error);
    const { state, failure, pending } = useReport(report);
    // Whatever was stored since then, the place can be too.
    useEffect(() => {
      const last = reading.get();
      if (last && reading.error()) reading.update(last);
    }, [state, reading]);
    useLayoutEffect(() => {
      let live = true;
      void Promise.all([report.load(), reading.load()]).then(() => {
        if (!live) return;
        const prior = reading.get(),
          current = draft.get().state;
        let initial;
        if (prior && current) {
          const selection = carried(prior, scope?.carry?.get());
          const requestedCopy = scope?.approved ?? request?.approvedId;
          if (requestedCopy) selection.approvedId = requestedCopy;
          else if (scope?.pane || request) delete selection.approvedId;
          const { view: checked, moved: relocated } = checkedView(selection, current);
          if (relocated) warn(true);
          if (!scope && request?.focus) checked.focus = request.focus;
          checked.pane = scope?.pane ?? request?.pane ?? checked.pane;
          if (versionExists(current, revisionId, checked.approvedId)) {
            reading.update(checked);
            initial = checked;
          }
        }
        scope?.onReady(initial);
        setReady(true);
      });
      return () => {
        live = false;
      };
    }, [report, reading, attempt]);
    useLayoutEffect(() => {
      const previous = reading.get();
      if (
        !ready ||
        !state ||
        !previous ||
        !versionExists(state, revisionId, approved) ||
        !scope?.pane
      )
        return;
      if (previous.pane === pane && approved === previous.approvedId) return;
      const next = { ...previous, pane };
      if (approved) next.approvedId = approved;
      else delete next.approvedId;
      reading.update(next);
    }, [ready, pane, approved, scope?.pane, state, reading, revisionId]);
    useLayoutEffect(() => {
      if (!revisionId && state) drafts.set(report, state.draft);
    }, [report, revisionId, state]);
    // What the address asks for besides the version.
    const { compare, review } = scope ?? {};
    useLayoutEffect(() => {
      if (ready && compare && state)
        report.openLayer({ kind: "compare", from: revisionId ?? comparisonStart(state), to: null });
    }, [ready, compare]);
    useLayoutEffect(() => {
      if (ready && review)
        void report.open(review.changeId).then((a) => miss(a.ok ? undefined : a.reason));
    }, [ready, review, report]);
    // The report is a page of its own and starts at its reading position.
    const instead = (message: ReactNode) => (
      <ui.Page key="instead" paper title={word("report")} landmark={landmark}>
        {message}
      </ui.Page>
    );
    const loading = instead(<ui.EmptyState kind="loading" title={word("loading")} />);
    if (!ready) return loading;
    if (!state)
      return instead(
        <ui.EmptyState
          kind="error"
          icon="warning"
          title={word(failure === "offline" ? "loadError" : "unavailable")}
          action={{
            label: word("retryWrite"),
            onPress() {
              setReady(false);
              retryLoad((n) => n + 1);
            },
          }}
        />,
      );
    if (!position || !view)
      return lost ? (
        <ui.Stack>
          <ui.Notice
            placement="banner"
            message={word("modeError")}
            action={{ label: word("retryWrite"), onPress: () => void reading.load() }}
          />
          {(["editing", "reviewing"] as const).map((mode) => (
            <ui.Button
              key={mode}
              label={word(mode === "editing" ? "edit" : "review")}
              onPress={() => reading.update({ mode, pane, ...(revisionId && { revisionId }) })}
            />
          ))}
        </ui.Stack>
      ) : (
        loading
      );
    if (!versionExists(state, revisionId, approved)) {
      return (
        <ui.Stack>
          <ui.Notice
            placement="banner"
            message={word("missing")}
            action={{ label: word("retryWrite"), onPress: draft.retry }}
          />
          <ui.Button
            label={word("openDraft")}
            onPress={() => navigate({ pane: "report", mode: position.mode })}
          />
          {listedRevisions(state).map((revision) => (
            <ui.Button
              key={revision.id}
              label={versionLabel(state, revision.id, { resultName })}
              onPress={() =>
                navigate({ pane: "report", mode: position.mode, revisionId: revision.id })
              }
            />
          ))}
          {state.approved.map((copy) => (
            <ui.Button
              key={copy.id}
              label={versionLabel(state, copy.revisionId, { approvedId: copy.id })}
              onPress={() =>
                navigate({
                  pane: "report",
                  mode: position.mode,
                  revisionId: copy.revisionId,
                  approvedId: copy.id,
                })
              }
            />
          ))}
        </ui.Stack>
      );
    }
    const parts = placeOf({ readOnly, onSource, revisionLink, resultName }, report, view, navigate);
    const seat: Seat = (range = report.get().selection ?? view.selection) => {
      if (revisionId) return;
      // A selection of its own makes the editor take it again.
      navigate({ ...view, focus: "editor", ...(range && { selection: caretOf(range) }) });
    };
    return (
      <ui.Page
        paper
        title={{ data: state.title }}
        landmark={landmark}
        {...(view.reportScroll && { initialPosition: view.reportScroll })}
        onPositionChange={(anchor) => reading.remember("reportScroll", anchor)}
      >
        <ui.Inset space={3}>
          {children ? children(parts) : <Panel {...parts} header={header} />}
          {/* These stand at the edge of the page, so the text keeps its place. */}
          {moved && (
            <ui.Notice
              placement="page"
              message={word("anchor")}
              dismissible
              onDismiss={() => warn(false)}
            />
          )}
          {/* Text that waits matters more, and `ReportProblem` speaks of it. */}
          {lost && !pending && !failure && (
            <ui.Notice
              placement="page"
              tone="warning"
              message={word("lost")}
              action={{ label: word("retryWrite"), onPress: () => reading.update(position) }}
            />
          )}
          {missed && (
            <ui.Notice
              placement="page"
              message={missed}
              dismissible
              onDismiss={() => miss(undefined)}
            />
          )}
          {revisionId ? (
            <DraftNotice report={report} />
          ) : (
            <NewsNotice report={report} readOnly={readOnly} seat={seat} />
          )}
          <UnfitNotice
            report={report}
            view={view}
            readOnly={readOnly}
            onSettle={seat}
            {...(isCorrecting && { isCorrecting })}
          />
          <ReportProblem report={report} readOnly={readOnly} onRetry={seat} />
        </ui.Inset>
      </ui.Page>
    );
  }
  function PersistedReport(props: PersistedReportProps): ReactElement {
    const place = useReading(props);
    const { report, reading } = place;
    useLayoutEffect(() => {
      if (report && !props.scope) return () => standalone.set(report);
      return undefined;
    }, [report, !props.scope]);
    if (!report || !reading) return <></>;
    return <Bound {...props} key={resumeKey(place.entry)} place={{ ...place, report, reading }} />;
  }
  function usePlace(props: PersistedReportProps | undefined): VersionProps | undefined {
    const { report, view: read, pane, approved, entry, navigate } = useReading(props);
    const now = useSyncExternalStore(
      report?.subscribe ?? idle,
      report?.get ?? empty,
      report?.get ?? empty,
    );
    if (!props || !report || !now?.state) return undefined;
    const { revisionId } = entry;
    if (!versionExists(now.state, revisionId, approved)) return undefined;
    // On the way to another version its reading position comes a moment later. A header that went away until then
    // would flicker and lose the keyboard focus.
    const view: ReportView = read ?? {
      pane,
      mode: "editing",
      ...(revisionId && { revisionId }),
      ...(approved && { approvedId: approved }),
    };
    return placeOf(props, report, view, navigate);
  }
  return { PersistedReport, usePlace };
}
