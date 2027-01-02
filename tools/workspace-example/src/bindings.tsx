// oxlint-disable-next-line import/no-unassigned-import -- optional editor styles
import "@keel-kit/report-ui/editor.css";
// oxlint-disable-next-line import/no-unassigned-import -- optional workbook controls
import "@keel-kit/report-ui/workbook.css";
// oxlint-disable-next-line import/no-unassigned-import -- optional presentation controls
import "@keel-kit/report-ui/presentation.css";
// oxlint-disable-next-line import/no-unassigned-import -- optional export preview
import "@keel-kit/report-ui/export.css";
import type { Route } from "@keel-kit/app-shell";
import { systemIds } from "@keel-kit/base";
import { msg } from "@keel-kit/copy";
import { guardReload } from "@keel-kit/installable/web";
import { createReportUi, reportCopy } from "@keel-kit/report-ui";
import { ExportSheet, exportCopy } from "@keel-kit/report-ui/export";
import {
  PresentationComparison,
  presentationCopy,
  rehearsalCopy,
  slideArtCopy,
} from "@keel-kit/report-ui/presentation";
import { traceCopy } from "@keel-kit/report-ui/trace";
import { WorkbookComparison, workbookCopy } from "@keel-kit/report-ui/workbook";
import { ReportPreview } from "@keel-kit/ui-web/preview";
import { lazy, Suspense, useState, useSyncExternalStore } from "react";
import { exampleCopy } from "./copy.ts";
import { linkControls } from "./links.tsx";
import { automaticAnswer } from "./look.ts";
import { useView } from "./settings.ts";
// oxlint-disable-next-line import/no-unassigned-import -- optional source controls
import "@keel-kit/report-ui/trace.css";
import type { createReportClient } from "./report-client.ts";
import { routes } from "./routes.ts";
import { ui } from "./surface.tsx";

const ReportEditor = lazy(async () => ({
  default: (await import("@keel-kit/report-ui/editor")).ReportEditor,
}));

export const reportNamespaces = [
  reportCopy,
  exportCopy,
  workbookCopy,
  traceCopy,
  presentationCopy,
  slideArtCopy,
  rehearsalCopy,
  exampleCopy,
];
type Client = ReturnType<typeof createReportClient>;

export const bindReports = (
  client: Client,
  go: (route: Route) => void = (route) => location.assign(routes.codec.format(route)),
  managed?: Parameters<typeof guardReload>[1],
  onSelection?: (doc: string, range: string) => void,
) =>
  createReportUi(ui, {
    Export(props) {
      const { locale } = useView();
      return (
        <ExportSheet
          {...props}
          ui={ui}
          prepare={client.prepareExport}
          renderFile={(plan, format) => client.exportFile(plan, format, locale)}
        />
      );
    },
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
    ...linkControls(client, go, onSelection),
    PresentationComparison,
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
