# @keel-kit/theme-studio

## Purpose

Edit theme documents in an app or a local browser. Compare live previews, inspect component states and check contrast and material legibility before saving a revision. The editor uses Keel primitives throughout. Its contract tests enforce the `app` profile of `ui-guard`.

## Install

Install `@keel-kit/theme-studio` and its toolkit peers at matching exact versions with React and React DOM 19. Add `@keel-kit/file-store` for disk storage and Vite 8 for the local host.

## API

```tsx
import "@keel-kit/ui-web/styles.css";
import { CopyProvider } from "@keel-kit/copy/react";
import { uiCopy } from "@keel-kit/ui-contracts";
import { PRESET_IDS, themePreset } from "@keel-kit/theme/authoring";
import { SAMPLE_REGISTRY } from "@keel-kit/ui-contracts/specimens";
import { ThemeStudio } from "@keel-kit/theme-studio";
import { memoryThemeStore } from "@keel-kit/theme-studio/testing/theme-store";
import { createRoot } from "react-dom/client";

const store = memoryThemeStore(PRESET_IDS.map(themePreset));
const root = document.createElement("main");
document.body.append(root);
createRoot(root).render(
  <CopyProvider namespaces={[uiCopy]} defaultLocale="en">
    <ThemeStudio store={store} registry={SAMPLE_REGISTRY} />
  </CopyProvider>
);
```

For a local editing session, run these commands from the installed project.

```sh
pnpm exec keel-studio new coast --from sea-glass --out themes/coast.json
pnpm exec keel-studio new ledger --from ledger --out themes/ledger.json
pnpm exec keel-studio generate river --seed '#2e7d8c' --out themes/river.json
pnpm exec keel-studio open themes/*.json
```

Use the printed loopback address. Add `--port 4173` for a fixed port or `--registry ./registry.ts` for a trusted module with a default registry export. The file name must match the document ID. Only the files selected at startup are editable. Stop the host with Ctrl+C.

`keel-studio native themes/coast.json --out app/theme.json` writes the phone values for the [Swift and Compose libraries](../../native/README.md#theme-and-controls). Add `--form desktop` for the desktop values. It replaces an existing output file.

`keel-studio --version` prints the installed Theme Studio package version without opening the editor.

## Editing

Choose Sea glass, Clay or Paper. Use **Create from colour** to change the accent, ground and chart palette. Lock any of Colours, Shape, Typography, Layout & spacing, Surfaces and Motion to keep its settings when changing presets. The name field changes the label while the document ID stays fixed.

Switch the preview between Trip, Bottom sheet and Popover. Try the legend, drag the sheet, or sort stops over the chart. Half speed, reduced motion and reduced transparency affect the preview only. On a phone the preview fits above the Editor selector. Tap the preview or Expand preview to use it at actual size, then Back to editor to continue editing. On desktop, Focus hides the editor.

Compare a draft with a saved version or a preset. Narrow workspaces switch between Saved and Working, including in the expanded phone preview. Use Undo and Redo for edits, including project imports and history restores. With focus on a workbench control outside a text field, use Command or Control with Z to undo and add Shift to redo.

**Checks** reports issues across both modes and forms. A failing theme stays editable. Fix the indicated setting or replace the settings with a verified preset. Review application content and materials on target devices before shipping.

## Files and history

Save version writes a validated theme to the active store. In the guide, reloading or closing the tab clears its versions. Export a Studio project to keep the current draft and editor settings. Exports omit revision history. History lists the current version first. Restore makes a draft and leaves the saved versions intact. Version 1 files open with a solid popover and migrate to version 2 on save. The CLI keeps the previous document in the history directory.

Export a theme for an application or chart colours with their markers and dash patterns. The agent brief is a local text download. To keep the starting colour, preset and section locks across sessions, export a Studio project. Choose **History → Open Studio project** to load it as a draft for the selected document. A project can carry a different theme ID without changing the save destination. Store project and chart files outside a directory opened with a theme wildcard.

## Seams

Use the optional `saveNotice` label to explain how long versions last beside the save controls. Pass a ThemeStore, optional preview frames, a view subset, clock and pick aggregator. Inspect theme opens the document picker, specimen catalogue, custom frames, comparison and revision note. The first frame accompanies seed edits there. Passing `views` mounts the selected inspector views directly. Register any frame labels with the surrounding CopyProvider. The file store in `./node` uses atomic replacement and keeps prior JSON under `.history`. Use one writer per directory. The memory store lasts for the instance lifetime.

## Testing

Use `describeThemeStoreConformance` from `./testing` with an empty store. The rounded and ledger scaffolds remain available. Open Theme studio in the guide to try the memory store.

## Lessons

A failing draft remains editable. Check the indicated mode and form, then save after correcting the issue. Restore history as a draft to keep earlier revisions intact.
