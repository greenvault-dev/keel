import type { Cancel } from "@keel-kit/base";
import { useLabel } from "@keel-kit/copy/react";
import {
  type DocumentStore,
  type ReportView,
  type ResumeKey,
  type ResumeStore,
  resumeKey,
} from "@keel-kit/documents";
import type { PageProps, PrimitiveComponents, UiRegistry } from "@keel-kit/ui-contracts";
import {
  type ReactElement,
  type ReactNode,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
} from "react";
import { word } from "./copy.ts";
import { createDraft, type Draft } from "./draft.ts";
import type { ReportAdapters, ReportPanelProps } from "./index.ts";
import type { ReportUi } from "./panel.tsx";
import { versionLabel } from "./projection.ts";
import { checkedView, createReadingCache, type Reading, versionExists } from "./resume.ts";

export interface ReportHost {
  documents: DocumentStore;
  resume: ResumeStore;
  subscribe?(this: void, cb: (documentId: string) => void): Cancel;
}

/** A router can supply its active view and share it with another pane. */
export interface ReportScope {
  entry: ResumeKey;
  reading: Reading;
  pane?: ReportView["pane"];
  approved?: string;
  compare?: ReportPanelProps["initialCompare"];
  review?: ReportPanelProps["initialReview"];
  focus: boolean;
  onReady(view?: ReportView): void;
  onView(view: ReportView): void;
}

export interface PersistedReportProps extends Pick<PageProps<ReactNode>, "landmark"> {
  host: ReportHost;
  documentId: string;
  readOnly?: boolean;
  scope?: ReportScope;
  onSource?: ReportPanelProps["onSource"];
  revisionLink?: ReportPanelProps["revisionLink"];
}

export function persisted<R extends UiRegistry>(
  ui: PrimitiveComponents<R, ReactNode>,
  { ids, hold }: ReportAdapters,
  { ReportPanel, Comparison }: Pick<ReportUi, "ReportPanel" | "Comparison">,
): ReportUi["PersistedReport"] {
  const drafts = new WeakMap<DocumentStore, Map<string, Draft>>();
  const readingFor = createReadingCache();
  function Bound({
    host,
    documentId,
    readOnly = false,
    scope,
    landmark = "main",
    onSource,
    revisionLink,
    entry,
    request,
    open,
  }: PersistedReportProps & {
    entry: ResumeKey;
    request?: ReportView;
    open(this: void, view: ReportView): void;
  }) {
    const { revisionId } = entry;
    const { text } = useLabel();
    const [ready, setReady] = useState(false);
    const [attempt, retryLoad] = useState(0);
    const [moved, warn] = useState(false);
    const [draft] = useState(() => {
      const byId = drafts.get(host.documents) ?? new Map<string, Draft>();
      const item = byId.get(documentId) ?? createDraft(documentId, host.documents, ids, hold);
      byId.set(documentId, item);
      drafts.set(host.documents, byId);
      return item;
    });
    const [reading] = useState(() => scope?.reading ?? readingFor(host.resume, entry));
    const position = useSyncExternalStore(reading.subscribe, reading.get, reading.get);
    const lost = useSyncExternalStore(reading.subscribe, reading.error, reading.error);
    const snapshot = useSyncExternalStore(draft.subscribe, draft.get, draft.get);
    const { state, pending, failure: problem, remote, local } = snapshot;
    useLayoutEffect(() => {
      let live = true;
      const cancel = host.subscribe?.((id) => {
        if (id === documentId) void draft.load();
      });
      void Promise.all([draft.load(), reading.load()]).then(() => {
        if (!live) return;
        const prior = reading.get(),
          current = draft.get().state;
        let initial;
        if (prior && current) {
          const selection = { ...prior };
          const requestedCopy = scope?.approved ?? request?.approvedId;
          if (requestedCopy) selection.approvedId = requestedCopy;
          else if (scope?.pane || request) delete selection.approvedId;
          const { view, moved: relocated } = checkedView(selection, current);
          if (relocated) warn(true);
          view.pane = scope?.pane ?? request?.pane ?? view.pane;
          if (versionExists(current, revisionId, view.approvedId)) {
            reading.update(view);
            initial = view;
          }
        }
        scope?.onReady(initial);
        setReady(true);
      });
      return () => {
        live = false;
        cancel?.();
      };
    }, [draft, reading, attempt]);
    const pane = scope?.pane ?? position?.pane ?? "report";
    const approved = scope?.pane ? scope.approved : position?.approvedId;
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
    function navigate(next: ReportView) {
      const latest = draft.get().state;
      if (!revisionId && latest && next.selection !== position?.selection)
        next = { ...next, generation: latest.generation };
      if (scope) scope.onView(next);
      else if ((next.revisionId ?? null) !== revisionId) open(next);
      else reading.update(next);
    }
    const loading = <ui.Text text={word("loading")} />;
    if (!ready) return loading;
    if (!state)
      return (
        <ui.Page title={word("report")} landmark={landmark}>
          <ui.Inset space={3}>
            <ui.Stack>
              <ui.Text
                role="headline"
                text={word(problem === "offline" ? "loadError" : "unavailable")}
              />
              <ui.Button
                label={word("retryWrite")}
                onPress={() => {
                  setReady(false);
                  retryLoad((n) => n + 1);
                }}
              />
            </ui.Stack>
          </ui.Inset>
        </ui.Page>
      );
    if (!position)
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
          {state.revisions.map((revision) => (
            <ui.Button
              key={revision.id}
              label={versionLabel(state, revision.id)}
              onPress={() =>
                navigate({ pane: "report", mode: position.mode, revisionId: revision.id })
              }
            />
          ))}
          {state.approved.map((copy) => (
            <ui.Button
              key={copy.id}
              label={versionLabel(state, copy.revisionId, copy.id)}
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
    const view = { ...position, pane };
    if (approved) view.approvedId = approved;
    else delete view.approvedId;
    if (scope && !scope.focus) delete view.focus;
    const retry = () => {
      if (!revisionId) navigate({ ...view, focus: "editor" });
      draft.retry();
    };
    return (
      <ui.Page
        title={{ data: state.title }}
        landmark={landmark}
        {...(view.reportScroll && { initialPosition: view.reportScroll })}
        onPositionChange={(anchor) => reading.remember("reportScroll", anchor)}
      >
        <ui.Inset space={3}>
          <ui.Stack gap={2}>
            {moved && (
              <ui.Notice
                placement="inline"
                message={word("anchor")}
                dismissible
                onDismiss={() => warn(false)}
              />
            )}
            {lost && (
              <ui.Notice
                placement="inline"
                message={word("lost")}
                action={{ label: word("retryWrite"), onPress: () => reading.update(position) }}
              />
            )}
            {readOnly && <ui.Notice placement="banner" message={word("forbidden")} />}
            {!revisionId && snapshot.updated && (
              <ui.Notice
                placement="inline"
                message={word("updated")}
                dismissible
                onDismiss={draft.dismissUpdate}
              />
            )}
            {problem && (
              <ui.Notice
                placement="banner"
                message={word(
                  problem === "conflict"
                    ? "competing"
                    : problem === "offline" && !pending
                      ? "refreshError"
                      : problem,
                )}
                {...(!remote && { action: { label: word("retryWrite"), onPress: retry } })}
              />
            )}
            {remote && (
              <ui.Stack>
                {local && (
                  <Comparison
                    before={remote.draft}
                    after={local}
                    beforeLabel={word("remote")}
                    afterLabel={word("mine")}
                  />
                )}
                <ui.Inline wrap>
                  {local && (
                    <ui.Button
                      disabled={readOnly}
                      label={word("keep")}
                      onPress={() => draft.choose("local", text(word("suggest")))}
                    />
                  )}
                  <ui.Button
                    variant="danger"
                    label={word("abandon")}
                    onPress={() => draft.choose("remote")}
                  />
                </ui.Inline>
              </ui.Stack>
            )}
            <ReportPanel
              state={state}
              initialCompare={scope?.compare ?? false}
              {...(scope?.review && { initialReview: scope.review })}
              {...(revisionLink && { revisionLink })}
              {...(!problem &&
                !revisionId &&
                !readOnly && { backup: pending ? ("saving" as const) : ("saved" as const) })}
              command={draft.command}
              view={view}
              readOnly={readOnly || snapshot.deciding}
              paused={!!problem}
              {...(!revisionId && snapshot.rejectedInput && { input: snapshot.rejectedInput })}
              onView={navigate}
              {...(onSource && { onSource })}
            />
          </ui.Stack>
        </ui.Inset>
      </ui.Page>
    );
  }
  return function PersistedReport(props: PersistedReportProps): ReactElement {
    const [current, setCurrent] = useState<{ documentId: string; view: ReportView }>();
    const request =
      !props.scope && current?.documentId === props.documentId ? current.view : undefined;
    const entry = props.scope?.entry ?? {
      taskId: null,
      documentId: props.documentId,
      revisionId: request?.revisionId ?? null,
    };
    return (
      <Bound
        {...props}
        entry={entry}
        key={resumeKey(entry)}
        {...(request && { request })}
        open={(view) => setCurrent({ documentId: props.documentId, view })}
      />
    );
  };
}
