import { systemIds } from "@keel-kit/base";
import { msg } from "@keel-kit/copy";
import { CopyProvider } from "@keel-kit/copy/react";
import { createReportUi, reportCopy } from "@keel-kit/report-ui";
import { guardReload } from "@keel-kit/report-ui/web";
import { harnessThemes } from "@keel-kit/theme/fixtures";
import { SAMPLE_REGISTRY as base } from "@keel-kit/ui-contracts/specimens";
import { memoryPreferenceStore } from "@keel-kit/ui-contracts/testing/preference-store";
import { createUi, type UiProviderProps } from "@keel-kit/ui-web";
import { ReportPreview } from "@keel-kit/ui-web/preview";
import { type ComponentProps, lazy, Suspense } from "react";
export const registry = {
  ...base,
  actions: { ...base.actions, rename: base.actions.more, remove: base.actions.discard },
  rowKinds: { ...base.rowKinds, thread: { leading: ["rename"], trailing: ["remove"] } },
} as const;
export const ui = createUi(registry);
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
const preferences = memoryPreferenceStore({ theme: "paper", mode: "light" });
const alternate = memoryPreferenceStore({ theme: "ledger", mode: "light" });
export function Surface({
  namespaces = [],
  packs,
  alternateTheme = false,
  ...props
}: Omit<UiProviderProps, "themes" | "preferences"> & {
  namespaces?: ComponentProps<typeof CopyProvider>["namespaces"];
  packs?: ComponentProps<typeof CopyProvider>["packs"];
  alternateTheme?: boolean;
}) {
  return (
    <CopyProvider
      namespaces={[reportCopy, ...namespaces]}
      packs={packs}
      defaultLocale="en"
      systemLocales={() => ["en"]}
    >
      <ui.UiProvider
        {...props}
        themes={harnessThemes}
        preferences={alternateTheme ? alternate : preferences}
      >
        {props.children}
      </ui.UiProvider>
    </CopyProvider>
  );
}
