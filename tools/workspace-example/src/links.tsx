import type { Route } from "@keel-kit/app-shell";
import { systemIds } from "@keel-kit/base";
import { msg } from "@keel-kit/copy";
import {
  type DocumentState,
  isBlank,
  presentationOf,
  type SlideSource,
  savedRevisions,
  workbookTable,
} from "@keel-kit/documents";
import {
  approvalOf,
  type DocumentPlace,
  type ReportTextProps,
  reportCopy,
  sections,
  useReport,
  versionLabel,
} from "@keel-kit/report-ui";
import { PresentationDocument } from "@keel-kit/report-ui/presentation";
import { TracePanel, traceCopy } from "@keel-kit/report-ui/trace";
import { WorkbookDocument } from "@keel-kit/report-ui/workbook";
import { ReportPreview } from "@keel-kit/ui-web/preview";
import { useEffect, useState, useSyncExternalStore } from "react";
import { exampleCopy } from "./copy.ts";
import { suggestSlide } from "./presentation.ts";
import type { TraceAction, TraceSnapshot } from "./protocol.ts";
import type { createReportClient } from "./report-client.ts";
import { routes } from "./routes.ts";
import { StartPresentation } from "./start-presentation.tsx";
import { ui } from "./surface.tsx";

type Client = ReturnType<typeof createReportClient>;
type Go = (route: Route) => void;
interface Props {
  client: Client;
  go: Go;
  documentId: string;
  range: string;
  close: () => void;
}
function Inspect({ client, go, documentId, range, close }: Props) {
  const { readonly, hideSource } = useSyncExternalStore(
    client.controls.subscribe,
    client.controls.get,
  );
  const [snapshot, load] = useState<TraceSnapshot>();
  const [note, tell] = useState<"linked" | "updatedLinks" | "outdated">();
  const [busy, work] = useState(false);
  const [inserted, remember] = useState<string>();
  useEffect(() => {
    let live = true;
    load(undefined);
    if (!hideSource)
      void client.trace(documentId, range).then(
        (s) => {
          if (live) load(s);
        },
        () => {
          if (live) tell("outdated");
        },
      );
    return () => {
      live = false;
    };
  }, [client, documentId, range, hideSource]);
  async function apply(action: TraceAction) {
    work(true);
    try {
      const id = await client.updateLinks(action);
      if (action.kind === "insert") remember(id);
      load(await client.trace(documentId, range));
      tell(action.kind === "insert" ? "linked" : "updatedLinks");
    } catch {
      load(undefined);
      tell("outdated");
    } finally {
      work(false);
    }
  }
  const basis = {
    sourceGeneration: snapshot?.sourceGeneration ?? -1,
    reportGeneration: snapshot?.reportGeneration ?? -1,
  };
  return (
    <ui.Sheet
      open
      title={msg(exampleCopy, "inspectLinks")}
      kind="modal"
      size="large"
      initialFocus="content"
      onDismiss={close}
      dismissible={!busy}
    >
      <ui.Stack gap={2}>
        {hideSource ? (
          <ui.Text text={msg(traceCopy, "unavailable")} />
        ) : (
          <>
            {note && <ui.Text text={msg(exampleCopy, note)} />}
            {inserted && snapshot?.trace.mode === "copy" && (
              <ui.Button
                variant="quiet"
                label={msg(traceCopy, "draft")}
                onPress={() => {
                  close();
                  go(
                    routes.target(
                      { taskId: null, documentId: inserted, revisionId: null },
                      "report",
                    ),
                  );
                }}
              />
            )}
            {snapshot ? (
              <TracePanel
                trace={snapshot.trace}
                busy={busy}
                readOnly={readonly || !!(inserted && snapshot.trace.mode === "copy")}
                onOpen={(id, revisionId) => {
                  close();
                  go(routes.target({ taskId: null, documentId: id, revisionId }, "report"));
                }}
                onInsert={(mode) =>
                  void apply({
                    kind: "insert",
                    operationId: systemIds.next(),
                    range,
                    mode,
                    ...basis,
                  })
                }
                onUndo={(id, generation) =>
                  void apply({
                    kind: "undo",
                    operationId: systemIds.next(),
                    documentId: id,
                    generation,
                    ...basis,
                  })
                }
                onRefresh={(id, ids) => {
                  const target = snapshot.trace.targets.find((t) => t.documentId === id);
                  if (target)
                    void apply({
                      kind: "refresh",
                      operationId: systemIds.next(),
                      documentId: id,
                      generation: target.generation,
                      ids,
                      ...basis,
                    });
                }}
              />
            ) : (
              !note && <ui.Text text={msg(reportCopy, "loading")} />
            )}
          </>
        )}
      </ui.Stack>
    </ui.Sheet>
  );
}

export function linkControls(
  client: Client,
  go: Go,
  onSelection?: (doc: string, range: string) => void,
) {
  function useLinks({ report, view }: ReportTextProps) {
    const { state, pending, failure } = useReport(report);
    const links = useSyncExternalStore(client.controls.subscribe, client.controls.links);
    const { hideSource } = useSyncExternalStore(client.controls.subscribe, client.controls.get);
    const [range, inspect] = useState<string>();
    const documentId = state?.id;
    const book = state && workbookTable(state.draft);
    const linked = documentId && links.includes(documentId);
    const enabled = !!(
      !hideSource &&
      state &&
      !view?.revisionId &&
      view?.pane !== "preview" &&
      (linked || book)
    );
    const disabled = !!(pending || failure);
    const label = msg(exampleCopy, linked ? "inspectLinks" : "useValues");
    const open = () => inspect(view?.cells ?? view?.selection?.id ?? "A1");
    return {
      state,
      action: enabled && !disabled ? { id: "inspect", label, run: open } : undefined,
      tools: enabled && documentId && (
        <>
          <ui.Inline gap={1}>
            <ui.Button variant="quiet" size="sm" label={label} disabled={disabled} onPress={open} />
          </ui.Inline>
          {range && (
            <Inspect
              client={client}
              go={go}
              documentId={documentId}
              range={range}
              close={() => inspect(undefined)}
            />
          )}
        </>
      ),
    };
  }
  function TextActions(props: ReportTextProps) {
    const { state, tools } = useLinks(props);
    return state && !props.readOnly && !props.view?.revisionId && isBlank(state.draft) ? (
      <StartPresentation client={client} go={go} />
    ) : (
      tools || null
    );
  }
  function Workbook(props: DocumentPlace) {
    const { tools, action } = useLinks(props);
    return (
      <>
        {tools}
        <WorkbookDocument {...props} onSelection={onSelection} selectionAction={action} />
      </>
    );
  }
  function Presentation(props: DocumentPlace) {
    const { tools, state } = useLinks(props);
    const { hideSource } = useSyncExternalStore(client.controls.subscribe, client.controls.get);
    const source = state && presentationOf(state.draft)?.source;
    return (
      <>
        {tools}
        <PresentationDocument
          {...props}
          {...(onSelection && { onSelection })}
          {...(!hideSource &&
            source && {
              onSourceReport: () =>
                go(
                  routes.target(
                    { taskId: null, documentId: source.documentId, revisionId: source.revisionId },
                    "report",
                  ),
                ),
            })}
          renderSource={(s) =>
            hideSource ? (
              <ui.Text text={msg(traceCopy, "unavailable")} />
            ) : (
              <Source key={JSON.stringify(s)} client={client} source={s} />
            )
          }
          suggest={suggestSlide}
        />
      </>
    );
  }
  return { TextActions, Workbook, Presentation };
}

/** The outline shows the precise source revision, even when the report has since changed. */
function Source({ source, client }: { source: SlideSource; client: Client }) {
  const { documentId, revisionId } = source;
  const [state, load] = useState<DocumentState | null>();
  useEffect(() => {
    let active = true;
    void client.documents.load(documentId).then((result) => {
      if (active) load(result.ok ? result.value : null);
    });
    return () => {
      active = false;
    };
  }, [documentId, client]);
  if (state === undefined) return <ui.Text text={msg(reportCopy, "loading")} />;
  const revision = state && savedRevisions(state).find((item) => item.id === revisionId);
  if (!state || !revision) return <ui.Text text={msg(reportCopy, "unavailable")} />;
  const approvedId = approvalOf(state, revisionId)?.id;
  return (
    <ui.Stack>
      <ui.Text text={{ data: state.title }} />
      <ui.Text text={versionLabel(state, revisionId, { approvedId })} />
      <ReportPreview
        title={{ data: state.title }}
        sections={sections(revision.report, "")}
        onError={() => load(null)}
      />
    </ui.Stack>
  );
}
