# @keel-kit/tokens

## Purpose

Colour maths, palette generators and the closed token vocabulary every theme fills. `resolveTokens` turns a
few seeds (two hue seeds, status hues, type, shape, space, elevation and duration picks) into the full token
set of one mode. CSS custom properties and native values are both generated from that one value, so neither
platform parses the other's strings.

## Install

```sh
pnpm add @keel-kit/tokens @keel-kit/result zod
```

Pin exact versions in applications; inside keel, `@keel-kit/result` and `zod` are caret peers. Available once
keel's packages are published. Node 22.18 or newer.

zod is installed with the package: tokens marks it an optional peer, since only `@keel-kit/tokens/schema`
imports it, but `@keel-kit/result` declares zod as a required peer of its own. What tokens guarantees is that
its root never loads zod: the root imports only `@keel-kit/result/invariant`, which imports nothing, so a bundle
that resolves or projects tokens carries no zod.

| Entry | Platform | Imports |
|---|---|---|
| `@keel-kit/tokens` | neutral | `@keel-kit/result/invariant` (peer), for `InvariantError`; no zod |
| `@keel-kit/tokens/color` | neutral | `@keel-kit/result/invariant` (peer), for `InvariantError`; no zod |
| `@keel-kit/tokens/schema` | neutral | `zod` (optional peer) |
| `@keel-kit/tokens/fixtures` | neutral | nothing |

Only `@keel-kit/tokens/schema` imports zod. The package's `.oxlintrc.json` forbids zod everywhere else in
`src`, and `test/root.test.ts` walks the root's imports and fails on any. Code that needs only the colour maths imports `@keel-kit/tokens/color`.

## API

```ts
// ./color, also re-exported from the root
type Hex = `#${string}`;                                   // every returned colour is lowercase #rrggbb
interface Oklch { l: number; c: number; h: number }
function parseHex(s: string): Hex | null;                  // strict #rrggbb, either case; a miss is "no colour"
function toOklch(hex: Hex): Oklch;
function toHex(c: Oklch): Hex;                             // out of gamut: chroma drops, L and hue stay
function contrastRatio(fg: Hex, bg: Hex): number;          // WCAG 2.x, 1 to 21
function over(fg: Hex, alpha: number, bg: Hex): Hex;       // sRGB blend, as a browser composites
function deltaEOk(a: Hex, b: Hex): number;                 // OKLab distance x 100 (black to white is 100)
function legibleOn(color: Hex, ground: Hex, min: 3 | 4.5): Hex;   // smallest OKLCH L move that reaches min

// root
function generateRamp(system: "oklch" | "cubehelix", seed: HueSeed, mode: Mode): Ramp;   // 12 steps, one L curve per mode
function generateSeries(count: number, mode: Mode, minDistance?: number): readonly Hex[];
function resolveTokens(seeds: TokenSeeds, mode: Mode): Tokens;
function contrastReport(t: Tokens): readonly { floor: ContrastFloor; ratio: number; pass: boolean }[];
function toCssVariables(t: Tokens): Readonly<Record<`--ui-${string}`, string>>;
function toNativeTokens(t: Tokens): NativeTokens;
function nestedRadius(outer: number, inset: number): number;
const CONTRAST_FLOORS: readonly ContrastFloor[];
// closed sets, each with its union type: MODES, COLOR_ROLES, STATUS_TONES, STATUS_PARTS, SHAPE_ROLES,
// TEXT_ROLES, FONT_ROLES, FONT_WEIGHTS, SPACE_STEPS, DURATIONS, DURATION_SCALE_NAMES, DURATION_SCALES,
// ELEVATIONS, ELEVATION_STYLES, DENSITIES, MATERIALS, MATERIAL_SURFACES, RAMP_SYSTEMS

// ./schema
const TokenSeedsSchema: z.ZodType<TokenSeeds>;              // strict; a hex in either case parses to lowercase;
                                                            // z.toJSONSchema keeps every rule, hex pattern included

// ./fixtures
RAMP_FIXTURES   // seed, system, mode -> the 12 steps generateRamp returns
WCAG_PAIRS      // published contrast ratios
PINNED_PALETTE  // a fixed palette that pins must reproduce exactly
PINNED_SCRIM_OPACITY  // that palette's scrim opacity per mode, pinned through color.scrimOpacity
SAMPLE_SEEDS    // a complete, valid TokenSeeds
```

### Authoring palettes

```ts
import { chartLines, paletteSeeds, parsePaletteSeed, resolveTokens } from "@keel-kit/tokens";
import { SAMPLE_SEEDS } from "@keel-kit/tokens/fixtures";

const seed = parsePaletteSeed("4654A4");
if (!seed) throw new Error("Choose a hex colour");
const color = paletteSeeds(SAMPLE_SEEDS.color, { seed, accent: "original", ground: "tinted" });
const light = resolveTokens({ ...SAMPLE_SEEDS, color }, "light");
const lines = chartLines("split", color.accent.hue, "light", light.color["bg-raised"]);
```

`parsePaletteSeed` trims input and accepts three or six hex digits with an optional leading hash. It returns a lowercase six-digit hex colour or null. Use the root’s `parseHex` or `HexSchema` from `@keel-kit/tokens/schema` for persisted colours. The schema also supplies the pattern for JSON Schema.

`paletteSeeds` replaces colour pins for both modes. Choose `muted`, `original` or `vivid` from `ACCENTS` and `neutral`, `tinted` or `warm` from `GROUNDS`. Original keeps the input fill when legible and adjusts lightness when necessary. Nearly grey inputs produce neutral accents. Page and raised grounds stay close together. Contrast checks apply to text and marks in their intended roles.

`CHART_SCHEMES` offers `related`, `split` and `spaced`. Related and split vary hue and lightness around the supplied hue and fall back to spaced lines if needed. `chartDistance(lines)` reports the smallest pairwise OKLab distance. `spacedChartLines(mode, ground, series)` reuses the first three series colours if they meet `SERIES_DISTANCE` (8) and `MARK_CONTRAST` (3∶1) after adjustment, otherwise it generates a legible triple. Pair each line with the corresponding marker and dash array from `CHART_MARKS` to distinguish series without relying on colour alone.

### Seeds

Colours are seeded in OKLCH, not hex: a hue in degrees (0 to 360) and a peak chroma (0 to 0.4). Exact hex
values enter only as pins.

```ts
interface HueSeed { hue: number; chroma: number }
interface FontFace { family: string; fallback: string[]; native?: string }   // native: the font name on phones
interface TokenSeeds {
  color: {
    system: "oklch" | "cubehelix";
    neutral: HueSeed;                    // greys: grounds, text, lines; a chroma near 0.01 tints them faintly
    accent: HueSeed;
    status: { success: number; warning: number; danger: number; info: number };   // hues in degrees
    series: number;                      // 0 to 16 categorical colours
    pin?: { light?: Partial<Record<ColorRole, Hex>>; dark?: Partial<Record<ColorRole, Hex>> };
    scrimOpacity?: { light?: number; dark?: number };                              // 0 to 1
  };
  type: { text: FontFace; display: FontFace; mono: FontFace; base: number; ratio: number;  // base 8 to 32 px,
    weights: { body: FontWeight; label: FontWeight; title: FontWeight } };           // ratio above 1, up to 2
  shape: { control: number; field: number; row: number; card: number; surface: number; concentric: boolean };
  space: { unit: 2 | 4; density: "compact" | "comfortable" | "spacious" };
  elevation: "none" | "soft" | "crisp";
  duration: "brisk" | "standard" | "calm";
}
```

From a brand hex to a resolved scheme: take the hue and chroma of the brand colour, and pin the brand colour
itself where it must appear exactly.

```ts
import { contrastReport, resolveTokens, toCssVariables, toOklch } from "@keel-kit/tokens";
import { TokenSeedsSchema } from "@keel-kit/tokens/schema";

const brand = "#1F7A5C";                         // from a style guide, in any case
const { h, c } = toOklch(brand);                 // h 166.2, c 0.096
const sans = { family: "Inter", fallback: ["system-ui", "sans-serif"] };
const seeds = TokenSeedsSchema.parse({
  color: {
    system: "oklch",
    neutral: { hue: h, chroma: 0.01 },
    accent: { hue: h, chroma: Math.min(c, 0.4) },
    status: { success: 150, warning: 75, danger: 25, info: 245 },
    series: 8,
    pin: { light: { "accent-fill": brand } },   // stored as "#1f7a5c"
  },
  type: {
    text: sans,
    display: sans,
    mono: { family: "ui-monospace", fallback: ["monospace"], native: "monospace" },
    base: 16,
    ratio: 1.2,
    weights: { body: 400, label: 500, title: 600 },
  },
  shape: { control: 8, field: 8, row: 10, card: 16, surface: 24, concentric: true },
  space: { unit: 4, density: "comfortable" },
  elevation: "soft",
  duration: "standard",
});

const light = resolveTokens(seeds, "light");
light.color["accent-fill"];   // "#1f7a5c", the pin
light.color["accent-ink"];    // "#ffffff"
light.color.accent;           // "#176a4f", accent text: at least 4.5 on bg and bg-raised
light.color.bg;               // "#f7f8f7"
contrastReport(light).filter((r) => !r.pass);   // []
resolveTokens(seeds, "dark").color["accent-fill"];   // "#64b897", generated: the pin is light-only
toCssVariables(light)["--ui-color-accent-fill"];     // "#1f7a5c"
```

`SAMPLE_SEEDS` in `@keel-kit/tokens/fixtures` is a complete set to start from.

A ramp's steps: 1 the page ground, 2 to 5 raised grounds and washes, 6 to 8 lines, 9 the solid fill, 10 its
hover, 11 low-contrast text, 12 high-contrast text. Both systems put every step on one fixed OKLCH
lightness curve per mode; cubehelix finds the point on its helix at that lightness.

Resolving: colour roles come from the neutral and accent ramps, status tones from their hues, series from
`generateSeries`. A pinned colour wins, lowercased (by the schema, and by `resolveTokens` for seeds that
skipped it), and is never adjusted; `color.scrimOpacity` pins the scrim opacity the same way. Every other
colour, status parts included, is moved in lightness by the smallest step at which all of its floors in
`CONTRAST_FLOORS` hold at once, so `contrastReport` on unpinned seeds is clean and a failing pin shows up
there. Focus follows the accent fill, pinned or moved. The washes and raised grounds (`bg-raised`,
`bg-elevated`, `bg-inset`, `accent-soft`, `selection` and every status `soft`) sit just off the page ground.
Separation: every unpinned wash and raised ground keeps at least the contrast it has with the neutral ramp's
own ground (1.04 to 1.24 for the sample seeds), and never less than 1.03, on any page ground, pinned or not.
The ramps alone give at least 1.034 across the seed range, so 1.03 only acts as a floor. On a pinned ground
each one is placed at that separation on the same side, lighter or darker; where that side is too close to
black or white it goes to the other side, so a wash on a pinned `#000000` or `#ffffff` stays visible. Text set
on a wash may then push it, but only further from the ground. On a mid-tone ground where the text that needs
the wash sits on both sides of it (`fg` white and `fg-muted` black, say), no colour clears every floor; the
wash keeps its separation, and the text floor it misses shows in `contrastReport` (for example
`fg-muted/bg-inset`). That happens only on grounds where neither black nor white reaches 7, which already
cannot hold `fg` at 7 (greys around `#777777`); a sweep of 2,852 pinned grounds, grey and tinted, in both
modes, on which black or white reaches 7.3, gave a clean report on every one. A pinned wash or raised ground is
the caller's choice and is not held apart from the ground.

Tint: on a pinned ground the washes also take its tint. The neutral ones (`bg-raised`, `bg-elevated`,
`bg-inset` and `neutral.soft`) take the ground's OKLCH hue and chroma: on the cream `#f5efe0` the raised
grounds are `#faf3e4` and `bg-inset` is `#ede7d9`, not grey. The hued ones (`accent-soft`, `selection` and the
other status `soft` washes) keep their own hue, so they still read as accent or status, and take the ground's
chroma where it is larger than their own; a hued wash below chroma 0.005 counts as neutral. Where sRGB cannot
hold the chroma at a wash's lightness, chroma drops and lightness and hue stay, and the contrast is solved on
the colour the wash becomes. A ground no more colourful than the neutral ramp's own, a pure grey among them,
leaves every wash as the ramps pick it.

Lines and text: a pinned ground moves only the washes and raised grounds. Lines and text (`fg`, `fg-muted`,
`fg-subtle`, `line`, `line-strong`) come from the neutral seed and keep its hue. On the cream ground with the
sample seeds (neutral hue 250) they are blue-grey: `line` `#d2d6db`, `fg` `#222427`. For a theme tinted
throughout, give the neutral seed the ground's hue as well:

```ts
import { contrastReport, resolveTokens, toOklch } from "@keel-kit/tokens";
import { SAMPLE_SEEDS } from "@keel-kit/tokens/fixtures";

const ground = "#f5efe0";
const { h } = toOklch(ground);                    // 88.7
const color = { ...SAMPLE_SEEDS.color, neutral: { hue: h, chroma: 0.02 }, pin: { light: { bg: ground } } };
const t = resolveTokens({ ...SAMPLE_SEEDS, color }, "light");
t.color.line;            // "#dad6cb", warm
t.color["line-strong"];  // "#bbb5a8"
t.color.fg;              // "#26241f"
t.color["fg-muted"];     // "#5f5a4f"
contrastReport(t).filter((r) => !r.pass);   // []
```

Contrast floors: `CONTRAST_FLOORS` is one fixed table, and `contrastReport` measures exactly these pairs.

| Text or mark | On | Floor |
|---|---|---|
| `fg` | `bg`, `bg-raised`, `bg-elevated` | 7 |
| `fg` | `bg-inset`, `accent-soft`, `selection` | 4.5 |
| `fg-muted` | `bg`, `bg-raised`, `bg-elevated`, `bg-inset` | 4.5 |
| `fg-subtle` | `bg`, `bg-raised` | 3 |
| `accent` | `bg`, `bg-raised` | 4.5 |
| `accent-ink` | `accent-fill` | 4.5 |
| `focus` | `bg` | 3 |
| `<tone>.fg` | `bg`, `<tone>.soft` | 4.5 |
| `<tone>.ink` | `<tone>.fill` | 4.5 |

Every other pairing has no floor and is not checked: among them `fg-subtle` on `bg-elevated` or `bg-inset`,
`accent` on `bg-elevated`, `bg-inset` or a wash, a status `fg` on the raised grounds, `focus` on the raised
grounds, a derived wash or raised ground on `bg` (its separation of at least 1.03 is kept by construction, as above), and `line` and
`line-strong` anywhere. Series colours are moved to clear 3 on `bg` only, and are not
in the report.

Errors: nothing returns a failure. A malformed hex literal, a non-finite lightness, chroma or opacity, or a
bad series count is a bug in the caller and throws `InvariantError` from `@keel-kit/result`.

Projections: CSS names are `--ui-color-<role>`, `--ui-status-<tone>-<part>`, `--ui-series-<n>`,
`--ui-font-<face>`, `--ui-text-<role>-{font,size,line,weight}`, `--ui-radius-<shape>`, `--ui-space-<step>`,
`--ui-size-{control-sm,control-md,control-lg,row}`, `--ui-duration-<d>`, `--ui-shadow-<elevation>`,
`--ui-scrim-opacity`, `--ui-concentric` (`1` or `0`) and `--ui-density`. Font names are CSS strings; generic
families (in any case), `-apple-system` and `BlinkMacSystemFont` stay unquoted. Native values are hex,
`rgba()` strings, numbers in points, `fontWeight` strings and React Native `boxShadow` layers, with
`concentric` and `density` as plain values.

```ts
import { resolveTokens, toCssVariables } from "@keel-kit/tokens";
import { TokenSeedsSchema } from "@keel-kit/tokens/schema";

const seeds = TokenSeedsSchema.parse(json);   // throws a ZodError on bad seeds; safeParse to branch instead
const vars = toCssVariables(resolveTokens(seeds, "dark"));
```

## Seams

None. Every function is pure. Fonts are only named (`FontFace`); loading them belongs to the renderer.

## Testing

`test/color.test.ts` checks contrast against the published WCAG pairs, the toOklch/toHex round trip over an
sRGB grid, gamut mapping, `legibleOn` (reaches the floor, moves only lightness) and cubehelix against d3's
reference values. `test/tokens.test.ts` replays every golden ramp, checks every step against the fixed
per-mode lightness curve, written out in the test rather than read from the generator, series distance up to
the schema's 16, a clean contrast report over a grid of seeds in both modes and systems and on pinned grey
grounds, washes and raised grounds that follow a pinned ground and stay visibly off it at black and white
and on mid-tone grounds, grey and tinted, where a miss shows as a text floor instead,
washes that take a tinted ground's hue and chroma (cream, tinted dark, saturated and gamut-limited grounds)
while status washes keep their hue, golden washes on pure grey and unpinned grounds, warm lines and text from a neutral seed in the ground's hue,
exact pins and scrim opacity, lowercased and malformed pins, focus on a pinned fill, a failing pin that is
reported, the two projections agreeing, font quoting, the seeds schema (an uppercase pin parses to lowercase)
and its JSON Schema, a root whose import graph reaches no zod (`test/root.test.ts`), and that `DURATION_SCALES` is total. A change that moves a generated colour fails the
ramp fixtures until they are regenerated on purpose.

## Lessons

- Store one colour format: lowercase `#rrggbb`. Data-sourced colours go through `parseHex` once, at the edge,
  instead of each view carrying its own check.
- Fix lightness per step and let chroma follow; reduce chroma, never lightness or hue, to reach the gamut.
  A cubehelix intensity is not a lightness: a grey-only power curve drifts far off at high chroma, so solve
  for the lightness on the helix instead.
- A text colour with several floors moves once, to the smallest step that holds them all; fitting one
  ground after another can undo the first fit.
- Build boundary schemas from parts JSON Schema can express; a custom check is dropped or rejected there.
- Floors are one role-pair table shared by every theme, not loose constants per palette. Generated colours
  slide in lightness to meet them; hand-set colours are checked, not trusted.
- Fills sit near the hue's gamut cusp and take whichever ink, white or a tinted dark, reads better.
- Series hues step by a large angle so neighbours differ most, and each new colour is checked against all
  earlier ones in OKLab, not only its neighbour.
- Generate the web and native projections from one resolved value; a platform that parses the other's CSS
  strings drifts.
- Elevation lives in one place; dark mode needs stronger, capped shadows drawn in black.
- Materials such as frost are vocabulary here and parameters in the theme, never part of the palette.
