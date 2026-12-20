# @keel-kit/report-ui

## Purpose

Edit a structured report, compare versions and decide on individual changes. A report panel works without a conversation or a workspace. Its editor and preview are supplied by the host.

## Install

Choose exact versions within the declared peer ranges. Install the selected renderer and its peers separately.

```sh
pnpm add --save-exact "@keel-kit/report-ui@$REPORT_UI_VERSION" "@keel-kit/documents@$DOCUMENTS_VERSION" "@keel-kit/base@$BASE_VERSION" "@keel-kit/result@$RESULT_VERSION" "@keel-kit/copy@$COPY_VERSION" "@keel-kit/ui-contracts@$UI_CONTRACTS_VERSION" "@keel-kit/icons@$ICONS_VERSION" "@keel-kit/motion@$MOTION_VERSION" "@keel-kit/tokens@$TOKENS_VERSION" react@19.3.1 zod@4.6.7
pnpm add -D --save-exact @types/react@19.3.3
```

For the optional web editor, add the following peers. A host that needs only the [isolated preview](../ui-web/README.md#api) can omit the editor and all of these peers.

```sh
pnpm add --save-exact prosemirror-history@1.5.3 prosemirror-model@1.25.13 prosemirror-state@1.4.4 prosemirror-transform@1.13.0 prosemirror-tables@1.8.5 prosemirror-view@1.44.4
```

## API

For browser leave warnings, install [installable and its peers](../installable/README.md#install). Bind the components once. Include `reportCopy` in the surrounding copy provider. Load the `./editor` entry only when opening the editor. Its optional `./editor.css` stylesheet reads the host theme tokens. Set `landmark="region"` on PersistedReport inside an existing main landmark.

```tsx
import { systemIds } from "@keel-kit/base";
import { createReportUi, type PersistedReportProps } from "@keel-kit/report-ui";
import { guardReload } from "@keel-kit/installable/web";
import { createUi } from "@keel-kit/ui-web";
import { ReportEditor } from "@keel-kit/report-ui/editor";
import "@keel-kit/report-ui/editor.css";
import { ReportPreview } from "@keel-kit/ui-web/preview";
import { SAMPLE_REGISTRY } from "@keel-kit/ui-contracts/specimens";

const ui = createUi(SAMPLE_REGISTRY);
const { PersistedReport, Comparison } = createReportUi(ui, {
  ids: systemIds, Editor: ReportEditor, Preview: ReportPreview, hold: guardReload(window),
});

export function Report(props: PersistedReportProps) {
  return <PersistedReport {...props} />;
}
```

Mount `<PersistedReport host={host} documentId={id} />` with authorized `host.documents` and `host.resume` stores. Bind once per principal. Optionally supply `host.subscribe(callback)` for incoming changes and an `onSource(origin, revisionId)` prop to open the exact request. No chat service is required. Set `readOnly` when the principal cannot write and enforce permissions in the host.

Saving creates a revision and keeps the draft editable. Open that revision explicitly to inspect or approve it. The report header shows the revision and the next action. Use Report actions for history, comparison, preview, comments or changing mode. Review opens one change at a time with the resulting text and affected comments. The sheet keeps all decisions available after the last pending change. History actions can compare a saved revision, start a draft from an approval or restore an older revision after showing what will change. Comparison shows each changed passage and cell first. Expand both reports for context. Structural and formatting changes show the full reports immediately. Supply `revisionLink(documentId, revisionId, approvedId?)` to enable copying an authorized link.

Right-click, the visible menu button, Shift+F10 or the menu key open the same commands. The web provider’s `menuPolicy` can adjust them by surface, including `report`, `changes`, `change`, `revision`, `comment` and `selection`. The selection menu includes the cell and row commands when the target is inside a table. Shift + right-click opens the browser menu. To mount `ReportEditor` directly, pass `Menu={ui.Menu}` and the optional action handlers from `ReportEditorProps`. The panel supplies these bindings automatically.

Click a cell to select its contents. Double-click or press Enter to edit it. In `ReportEditor`, use Enter to split paragraphs, Tab between cells, and Ctrl or Command with B or I for emphasis. Press Ctrl or Command with Z to undo typing, adding Shift to redo. Local keyboard history starts fresh when the document is replaced. Use the change controls for undoing accepted proposals.

Use `<Comparison before={a} after={b} />` on two authorized reports. `visibleReport(state, view)` resolves the saved version, approved copy, working draft or active suggestion. Validate version access before rendering. `sections(report, filter)` projects plain text and filtered rows for the isolated preview.

## Seams

For a controlled `ReportPanel`, supply the current document state and view, a command dispatcher that publishes typing optimistically and returns whether persistence succeeded, a view callback, read-only status and an origin callback. Scope the component to the active document and version. Keep view mode separate from pending changes. Capture an origin with its revision and require a permitted lookup. The [workspace](../workspace/README.md) supplies a `ReportScope` to `PersistedReport` so the conversation and report share a reading position. The report defaults to the main landmark. Pass `landmark="region"` when embedding it inside an existing main landmark or alongside another main surface.

For a custom surface, `createDraft(id, store, ids, hold)` handles ordered checkpoints and retries. `createReading(store, key)` serializes view saves. Use `createReadingCache()` for shared bindings. `versionExists` checks the requested revision and `checkedView` validates the stored selection. Supply `guardReload(window, holds)` as the web hold callback to combine an optional managed reload hold with the browser warning. A browser can suppress the prompt. Only acknowledged writes survive a forced close.

## Testing

Run `pnpm exec vitest run packages/report-ui/test` for projection, interrupted saves, conflict comparison, view recovery and mode persistence. The [local example](../../tools/workspace-example/README.md) also mounts individual surfaces.

## Lessons

Keep the operation ID stable across a lost acknowledgement. Continued typing updates a trailing checkpoint while a write is pending or paused. A conflict keeps the local text visible alongside the stored draft. Saving local text as a proposal keeps unrelated incoming edits and leaves the other writer’s draft and pending suggestion intact.

Let the author see what remains after a replacement and where each affected comment will go. Keep explicit decisions separate from saving. Show both full reports before restoring into a working draft. An approved copy remains frozen. Later approvals mark earlier copies as superseded and keep them accessible in History.
