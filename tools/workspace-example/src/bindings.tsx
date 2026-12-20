// oxlint-disable-next-line import/no-unassigned-import -- optional editor styles
import "@keel-kit/report-ui/editor.css";
import { systemIds } from "@keel-kit/base";
import { msg } from "@keel-kit/copy";
import { guardReload } from "@keel-kit/installable/web";
import { createReportUi, reportCopy } from "@keel-kit/report-ui";
import { ReportPreview } from "@keel-kit/ui-web/preview";
import { lazy, Suspense } from "react";
import { ui } from "./surface.tsx";

const ReportEditor = lazy(async () => ({
  default: (await import("@keel-kit/report-ui/editor")).ReportEditor,
}));

export const bindReports = (managed?: Parameters<typeof guardReload>[1]) =>
  createReportUi(ui, {
    Editor: (props) => (
      <Suspense fallback={<ui.Text text={msg(reportCopy, "loading")} />}>
        <ReportEditor {...props} />
      </Suspense>
    ),
    hold: guardReload(window, managed),
    Preview: ReportPreview,
    ids: systemIds,
  });
