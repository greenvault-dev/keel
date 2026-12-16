# @keel-kit/theme-studio

## Purpose

Edit theme documents in an app or a local browser. Compare live previews, inspect component states and check contrast and material legibility before saving a revision. The editor uses Keel primitives throughout. Its contract tests enforce the `app` profile of `ui-guard`.

## Install

Install `@keel-kit/theme-studio` and its toolkit peers at matching exact versions with React and React DOM 19. Add `@keel-kit/file-store` for disk storage and Vite 8 for the local host.

## API

```tsx
import "@keel-kit/ui-web/styles.css";
import { CopyProvider } from "@keel-kit/copy/react";
import { paper, ledger } from "@keel-kit/theme/fixtures";
import { SAMPLE_REGISTRY } from "@keel-kit/ui-contracts/specimens";
import { ThemeStudio } from "@keel-kit/theme-studio";
import { memoryThemeStore } from "@keel-kit/theme-studio/testing/theme-store";
import { createRoot } from "react-dom/client";

const store = memoryThemeStore([paper, ledger]);
const root = document.createElement("main");
document.body.append(root);
createRoot(root).render(
  <CopyProvider namespaces={[]} defaultLocale="en">
    <ThemeStudio store={store} registry={SAMPLE_REGISTRY} />
  </CopyProvider>
);
```

For a local editing session, run these commands from the installed project.

```sh
pnpm exec keel-studio new paper --from rounded --out themes/paper.json
pnpm exec keel-studio new ledger --from ledger --out themes/ledger.json
pnpm exec keel-studio open themes/*.json
```

Use the printed loopback address. Add `--port 4173` for a fixed port or `--registry ./registry.ts` for a trusted module with a default registry export. The file name must match the document ID. Only the files selected at startup are editable. Stop the host with Ctrl+C.

## Seams

Pass a ThemeStore, optional preview frames, a view subset, clock and pick aggregator. The first frame accompanies edits. Register any frame labels with the surrounding CopyProvider. The file store in `./node` uses atomic replacement and keeps prior JSON under `.history`. Use one writer per directory. The memory store lasts for the instance lifetime.

## Testing

Use `describeThemeStoreConformance` from `./testing` with an empty store. Both presets pass the shared theme contract. Open Theme studio in the guide to try the memory store.

## Lessons

A failing draft remains editable. Check the indicated mode and form, then save after correcting the issue. Restore history as a draft to keep earlier revisions intact.
