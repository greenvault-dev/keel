# @keel-kit/theme

## Purpose

A checked theme is one immutable document. Its recipes cover every primitive, both forms are explicit and a parent id records lineage only. Each renderer projects the same choices.

## Install

Set `VERSION` to the exact package version. For a web app using the example below, install the theme and its matching peers together.

```sh
pnpm add --save-exact "@keel-kit/theme@$VERSION" "@keel-kit/tokens@$VERSION" "@keel-kit/ui-contracts@$VERSION" "@keel-kit/icons@$VERSION" "@keel-kit/copy@$VERSION" "@keel-kit/result@$VERSION" "@keel-kit/device@$VERSION" zod@4
```

Only `./web` requires device. Add the matching `@keel-kit/contract-kit` as a development dependency for `./testing`.

## API

```ts
import { defineTheme, THEME_VERSION, themeSet } from "@keel-kit/theme";
import { projectWeb } from "@keel-kit/theme/web";
import { projectNative } from "@keel-kit/theme/native";
import { SAMPLE_SEEDS } from "@keel-kit/tokens/fixtures";
import { RECIPE_PRESETS } from "@keel-kit/ui-contracts";

const paper = defineTheme({
  version: THEME_VERSION,
  id: "paper",
  label: "Paper",
  defaultMode: "system",
  tokens: SAMPLE_SEEDS,
  form: { phone: {}, desktop: { density: "compact", textSize: 16 } },
  material: {
    surfaces: { bar: "frost", sheet: "solid", peek: "solid", menu: "hairline", drawer: "solid", notice: "solid", card: "solid", toolbar: "solid" },
    frost: { opacity: 0.9, blur: 16 },
  },
  icons: { stroke: "regular" },
  recipes: RECIPE_PRESETS.rounded,
  vocabulary: { stateForm: "word", labelCase: "sentence", factFace: "sans", timeStyle: "clock" },
});
const themes = themeSet(paper);
const { css } = projectWeb(paper);
const native = projectNative(paper, "dark", "phone");
```

### Loading and checking

Use `parseTheme(json, "strict")` for committed data. Any issue fails. `defineTheme` throws an InvariantError for a bad literal. `ThemeDocumentSchema` and `THEME_JSON_SCHEMA` describe the shape. `checkTheme` includes the visual checks.

Use `parseTheme(json, "lenient")` for stored documents. Check `result.ok` before using `result.value.theme`. Inspect `issues` before adopting a theme with visual misses and `replaced` before saving it back. Recipe retirements run in primitive, parameter, value order. A null destination removes a key. An existing current key wins a collision. Unknown values and incomplete tables fail. Version 1 is the first document shape. `migrateTheme` returns an empty list of applied steps for it and rejects unknown versions.

`themes.get(id)` returns undefined for a missing id. `themes.add(theme)` returns a new set. Duplicate ids throw. `resolveTheme(theme, mode, form, preferences)` resolves the seed and form picks and flattens materials to solid for reduced transparency or increased contrast.

### Projections

Apply `rootAttributes({ theme, mode, form, pointer })` to the root or shadow host. Use `projectWeb(theme, { scope: ":host" })` for a shadow host. The sheet includes `LAYER_ORDER`, token variables, material fallbacks and recipe variables. Renderers stamp recipe attributes from ui-contracts.

Insert `firstPaint(paper, { theme: paper.id, mode: "system" }, { storageKey: "appearance" }).headHtml` before other styles. It emits the sheet, optional font preloads and an inline script. Allow these in the page's content security policy. A saved ThemeChoice applies only to the supplied theme. The script samples the scheme, width and pointer once. A mounted app owns subsequent changes.

`./native` returns plain values with native fonts and shadows.

## Seams

The app loads documents and supplies user choices. Use the `PreferenceStore` and `PreferenceSource` interfaces from ui-contracts for persistence and platform preferences. For web first paint, save a JSON ThemeChoice at the same local storage key the script reads.

For a single-theme app, check the saved id as well as the mode. The shared schema accepts any nonempty theme id. Restrict it to the supplied theme so mounting the app preserves the first paint even when another theme wrote the last choice.

```ts
import { storedItem } from "@keel-kit/device";
import { browserStorage } from "@keel-kit/device/web";
import { themeChoiceSchema } from "@keel-kit/ui-contracts";
import { z } from "zod";

const backend = browserStorage("local");
const schema = themeChoiceSchema.and(z.object({ theme: z.literal(paper.id) }));
const choice = backend && storedItem(backend, "appearance", schema);
const mode = choice?.load()?.mode ?? "system";
```

## Testing

`./testing` exports `themeContract`, `describeThemeConformance` and provisional `SAMPLE_BACKDROPS`. Pass a fresh suite with themes and an optional snapshot callback. It receives the CSS once and native JSON for each mode and form. Treat snapshot names as data when deriving file paths from external theme ids.

## Lessons

Keep phone and desktop overrides together. Missing overrides and missing primitive recipes otherwise make a theme depend on defaults outside its document. Check every mode and form after resolution because a pinned colour can undo an otherwise legible palette.

Use `@keel-kit/theme/fixtures` for `paper`, `ledger` and their `harnessThemes` set in renderer tests.
