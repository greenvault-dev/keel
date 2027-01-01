// oxlint-disable-next-line import/no-unassigned-import -- optional editor styles
import "@keel-kit/report-ui/editor.css";
// oxlint-disable-next-line import/no-unassigned-import -- optional workbook controls
import "@keel-kit/report-ui/workbook.css";
// oxlint-disable-next-line import/no-unassigned-import -- optional presentation controls
import "@keel-kit/report-ui/presentation.css";
import type { Route } from "@keel-kit/app-shell";
import { systemIds } from "@keel-kit/base";
import { msg } from "@keel-kit/copy";
import { type DocumentState, type SlideSource, savedRevisions } from "@keel-kit/documents";
import { guardReload } from "@keel-kit/installable/web";
import {
  approvalOf,
  createReportUi,
  reportCopy,
  sections,
  versionLabel,
} from "@keel-kit/report-ui";
import {
  PresentationComparison,
  PresentationDocument,
  presentationCopy,
  rehearsalCopy,
  slideArtCopy,
} from "@keel-kit/report-ui/presentation";
import { WorkbookComparison, WorkbookDocument, workbookCopy } from "@keel-kit/report-ui/workbook";
import { ReportPreview } from "@keel-kit/ui-web/preview";
import { lazy, Suspense, useEffect, useState, useSyncExternalStore } from "react";
import { exampleCopy } from "./copy.ts";
import { automaticAnswer } from "./look.ts";
import { suggestSlide } from "./presentation.ts";
import type { createReportClient } from "./report-client.ts";
import { routes } from "./routes.ts";
import { ui } from "./surface.tsx";

const ReportEditor = lazy(async () => ({
  default: (await import("@keel-kit/report-ui/editor")).ReportEditor,
}));

export const reportNamespaces = [
  reportCopy,
  workbookCopy,
  presentationCopy,
  slideArtCopy,
  rehearsalCopy,
  exampleCopy,
];
type Client = ReturnType<typeof createReportClient>;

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
      <ui.Text text={versionLabel(state, revisionId, { approvedId })} />
      <ReportPreview
        title={{ data: state.title }}
        sections={sections(revision.report, "")}
        onError={() => load(null)}
      />
    </ui.Stack>
  );
}

export const bindReports = (
  client: Client,
  go: (route: Route) => void = (route) => location.assign(routes.codec.format(route)),
  managed?: Parameters<typeof guardReload>[1],
  onSelection?: (doc: string, range: string) => void,
) =>
  createReportUi(ui, {
    CreatePresentation({ documentId, revisionId }) {
      const { readonly } = useSyncExternalStore(
        (cb) => client.controls.subscribe(cb),
        client.controls.get,
      );
      const [status, set] = useState<"ready" | "creating" | "failed">("ready");
      async function create() {
        set("creating");
        try {
          const task = await client.createPresentation(documentId, revisionId);
          go(routes.target({ taskId: task.id, documentId: task.id, revisionId: null }, "report"));
          set("ready");
        } catch {
          set("failed");
        }
      }
      return (
        <ui.Stack align="start">
          <ui.Button
            variant="secondary"
            busy={status === "creating"}
            disabled={readonly}
            label={msg(exampleCopy, "createPresentation")}
            onPress={() => void create()}
          />
          {status === "failed" && <ui.Text text={msg(exampleCopy, "error")} />}
        </ui.Stack>
      );
    },
    Presentation: (props) => (
      <PresentationDocument
        {...props}
        {...(onSelection && { onSelection })}
        onSourceReport={({ documentId, revisionId }) =>
          go(routes.target({ taskId: null, documentId, revisionId }, "report"))
        }
        renderSource={(source) => (
          <Source key={JSON.stringify(source)} client={client} source={source} />
        )}
        suggest={suggestSlide}
      />
    ),
    PresentationComparison,
    Workbook: (props) => <WorkbookDocument {...props} onSelection={onSelection} />,
    WorkbookComparison,
    Editor: (props) => (
      <Suspense fallback={<ui.Text text={msg(reportCopy, "loading")} />}>
        <ReportEditor {...props} />
      </Suspense>
    ),
    hold: guardReload(window, managed),
    onLeave(draft, id) {
      const { state, failure } = draft.get();
      if (!state || failure) return;
      const answer = automaticAnswer(state, id);
      if (answer) void draft.command(answer);
    },
    Preview: ReportPreview,
    ids: systemIds,
  });
