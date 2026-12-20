# @keel-kit/report-ui

## Purpose

Edit a structured report, compare versions and decide on individual changes. A report panel works without a conversation or a workspace. Its editor and preview are supplied by the host.

## Install

Choose exact versions within the declared peer ranges. Install the selected renderer and its peers separately.

```sh
pnpm add --save-exact "@keel-kit/report-ui@$REPORT_UI_VERSION" "@keel-kit/documents@$DOCUMENTS_VERSION" "@keel-kit/base@$BASE_VERSION" "@keel-kit/result@$RESULT_VERSION" "@keel-kit/copy@$COPY_VERSION" "@keel-kit/ui-contracts@$UI_CONTRACTS_VERSION" "@keel-kit/icons@$ICONS_VERSION" "@keel-kit/motion@$MOTION_VERSION" "@keel-kit/tokens@$TOKENS_VERSION" react@19.3.1 zod@4.6.7
pnpm add -D --save-exact @types/react@19.3.3
```

## API

Bind the components once. Include `reportCopy` in the surrounding copy provider. The web binding uses the optional [structured editor peers](../ui-web/README.md#install).

```tsx
import { systemIds } from "@keel-kit/base";
import { createReportUi, type ReportPanelProps } from "@keel-kit/report-ui";
import { createUi } from "@keel-kit/ui-web";
import { ReportEditor } from "@keel-kit/ui-web/report-editor";
import { ReportPreview } from "@keel-kit/ui-web/preview";
import { SAMPLE_REGISTRY } from "@keel-kit/ui-contracts/specimens";

const ui = createUi(SAMPLE_REGISTRY);
const { ReportPanel, Comparison } = createReportUi(ui, {
  ids: systemIds, Editor: ReportEditor, Preview: ReportPreview,
});

export function Report(props: ReportPanelProps) {
  return <ReportPanel {...props} />;
}
```

Use `<Comparison before={a} after={b} />` on two authorized reports. `visibleReport(state, view)` resolves the saved version, approved copy, working draft or active suggestion. Validate version access before rendering. `sections(report, filter)` projects plain text and filtered rows for the isolated preview.

## Seams

Supply the current document state and view, a command dispatcher that publishes typing optimistically and returns whether persistence succeeded, a view callback, read-only status and an origin callback. Scope the component to the active document and version. Keep view mode separate from pending changes. Capture an origin with its revision and require a permitted lookup. The [workspace](../workspace/README.md) provides these bindings and coordinates interrupted saves.

## Testing

The projection contract covers switching between editing, suggestions and saved content. The [local example](../../tools/workspace-example/README.md) also mounts individual surfaces.

## Lessons

Let the author see what remains after a replacement and where each affected comment will go. Keep explicit decisions separate from saving. Show both full reports before restoring into a working draft. An approved copy remains frozen.
