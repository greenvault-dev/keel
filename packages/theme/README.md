# @keel-kit/theme

## Purpose

A checked theme is one immutable document. Its recipes cover every primitive, both forms are explicit and a parent id records lineage only. Each renderer projects the same choices.

## Install

Set each version variable to the exact version of its package and check the declared peer ranges. For a web app using the example below, install the theme and its matching peers together.

```sh
pnpm add --save-exact "@keel-kit/theme@$THEME_VERSION" "@keel-kit/tokens@$TOKENS_VERSION" "@keel-kit/ui-contracts@$UI_CONTRACTS_VERSION" "@keel-kit/icons@$ICONS_VERSION" "@keel-kit/copy@$COPY_VERSION" "@keel-kit/result@$RESULT_VERSION" "@keel-kit/device@$DEVICE_VERSION" zod@4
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
    surfaces: { bar: "frost", sheet: "solid", popover: "solid", peek: "solid", menu: "hairline", drawer: "solid", notice: "solid", card: "solid", toolbar: "solid" },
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

Use `parseTheme(json, "lenient")` for stored documents. Check `result.ok` before using `result.value.theme`. Inspect `issues` before adopting a theme with visual misses and `replaced` before saving it back. Recipe retirements run in primitive, parameter, value order. A null destination removes a key. An existing current key wins a collision. Unknown values and incomplete tables fail.

Version 2 adds an independent `material.surfaces.popover` and an optional `chart`. Both parse modes migrate version 1 first. The migration adds a solid popover, keeps all other surface choices and leaves the chart absent. `migrateTheme` reports `applied: [1]` for this upgrade and `applied: []` for current documents. It rejects unknown versions and version 1 documents containing version 2 fields. Use `parseTheme` to validate the entire result. For TypeScript literals, supply the new surface explicitly. Pins, gradients and chart colours parse to lowercase six-digit hex.

`themes.get(id)` returns undefined for a missing id. `themes.add(theme)` returns a new set. Duplicate ids throw. `resolveTheme(theme, mode, form, preferences)` resolves the seed and form picks and flattens materials to solid for reduced transparency or increased contrast.

### Authoring

```ts
import { defineTheme, resolveChartLines, resolveTheme } from "@keel-kit/theme";
import { applyPreset, colourTheme, themePreset } from "@keel-kit/theme/authoring";
import { CHART_MARKS } from "@keel-kit/tokens";

const base = themePreset("sea-glass");
const draft = colourTheme(base, { seed: "#4654a4", accent: "original", ground: "tinted" }, "split");
const mixed = applyPreset(draft, "clay", ["colours", "typography"]);
const theme = defineTheme({ ...mixed, id: "harbour", label: "Harbour" });
const lines = resolveChartLines(resolveTheme(theme, "light", "desktop"));
const marks = CHART_MARKS.map((mark, i) => ({ ...mark, colour: lines[i] }));
```

`themePreset` returns a checked document for each key in `PRESET_IDS`. The Paper preset has key `paper` and document id `studio-paper`, so it can share a theme set with the original `paper` and `ledger` fixtures. `applyPreset` keeps the host id, label, branding and unrelated recipes. Pass any of `THEME_SECTIONS` as locks to retain their settings.

| Section | Settings |
|---|---|
| `colours` | Palette, colour pins and optional chart |
| `shape` | Concentric radii, button, chip and search shapes |
| `typography` | Faces, type scale, weights and text sizes by form |
| `layout` | Space unit, densities by form, section group and row separator |
| `surfaces` | Materials, frost, elevation and scrim opacity by mode |
| `motion` | Duration scale |

`cornerProfile` sets matching field, row and control radii for `crisp`, `soft` and `round` with larger enclosing cards and surfaces. The button recipe picks `rounded` to match controls or `capsule` for a pill. Titles use the display face. Use the text face, `SERIF_FACE` or the mono face to change headings independently of body text.

`colourTheme` replaces the colour pins and recalculates both chart triples while keeping scrim opacity. Use `themeChart(doc, scheme)` to change only the chart. The document stores its scheme and the exact `light` and `dark` triples. Store the input seed, section locks and edit history with the editor project. Run `checkTheme` on edited documents before saving. Chart lines need at least 3∶1 contrast on the raised ground and a pairwise OKLab distance of 8 on the 0–100 scale.

### Projections

For an isolated document, `projectDocument(theme, mode, form)` emits only the active token variables and color scheme on the root. It requests no fonts or other resources.

Apply `rootAttributes({ theme, mode, form, pointer })` to the root or shadow host. Use `projectWeb(theme, { scope: ":host" })` for a shadow host. The sheet includes `LAYER_ORDER`, token variables, material fallbacks and recipe variables. Renderers stamp recipe attributes from ui-contracts.

Each scope projects `--ui-chart-1` through `--ui-chart-3` from `resolveChartLines`. If no chart was saved, the first three eligible local series colours supply the lines. A short or illegible triple uses a generated spaced palette. This keeps nested previews independent of the enclosing theme.

Insert `firstPaint(paper, { theme: paper.id, mode: "system" }, { storageKey: "appearance" }).headHtml` before other styles. It emits the sheet, optional font preloads and an inline script. Allow these in the page's content security policy. A saved ThemeChoice applies only to the supplied theme. The script samples the scheme, width and pointer once. A mounted app owns subsequent changes.

`./native` returns plain values with native fonts and shadows. `nativeThemeFile(theme, form)` puts the light and dark values of one form into a versioned object. The [Swift and Compose libraries](../../native/README.md#theme-and-controls) read it as JSON.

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

Use `@keel-kit/theme/fixtures` for `paper`, `ledger` and their `harnessThemes` set in renderer tests.

`./testing` exports `themeContract`, `describeThemeConformance` and provisional `SAMPLE_BACKDROPS`. Pass a fresh suite with themes and an optional snapshot callback. It receives the CSS once and native JSON for each mode and form. Treat snapshot names as data when deriving file paths from external theme ids.

## Lessons

Keep phone and desktop overrides together. Missing overrides and missing primitive recipes otherwise make a theme depend on defaults outside its document. Check every mode and form after resolution because a pinned colour can undo an otherwise legible palette.
