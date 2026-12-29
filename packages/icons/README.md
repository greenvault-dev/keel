# @keel-kit/icons

## Purpose

Glyphs as platform-neutral data: paths and circles on a 24-unit grid. A closed, generic base set covers the
actions every app needs; `defineIcons` closes a project's own set on top of it. The web draws the data as inline
SVG and native as react-native-svg, so both draw the same glyph; `iconSvg` writes it as an SVG string for
images, emails and server-rendered pages. A theme picks only the stroke weight; it never
swaps the set.

## Install

```sh
pnpm add @keel-kit/icons
pnpm add @keel-kit/result zod lucide     # only if you use ./lucide
pnpm add -D @keel-kit/contract-kit       # only if you use ./testing
```

Pin exact versions in applications. Available once keel's packages are published. Node 22.18 or newer.

The root needs no other package. `@keel-kit/result`, `lucide` and `@keel-kit/contract-kit` are optional peers,
each used by one subpath only. `./lucide` itself does not import zod; zod is on its install line because
`@keel-kit/result` declares it as a peer.

| Entry | Platform | Imports |
|---|---|---|
| `@keel-kit/icons` | neutral | nothing |
| `@keel-kit/icons/lucide` | neutral | `@keel-kit/result/invariant` (optional peer); no zod |
| `@keel-kit/icons/testing` | neutral | `@keel-kit/contract-kit` |

## API

```ts
type IconShape =
  | { readonly d: string; readonly fill?: "none" | "current" }
  | { readonly circle: readonly [cx: number, cy: number, r: number]; readonly fill?: "none" | "current" };
interface IconGlyph { readonly grid: 24; readonly shapes: readonly IconShape[] }

const BASE_ICON_IDS: readonly ["add", "archive", …, "comment"];   // 49 generic ids, closed
type BaseIconId = (typeof BASE_ICON_IDS)[number];
const BASE_ICONS: Readonly<Record<BaseIconId, IconGlyph>>;

interface IconSet<Id extends string> { readonly ids: readonly Id[]; readonly glyphs: Readonly<Record<Id, IconGlyph>> }
function defineIcons<const T extends Record<string, IconGlyph>>(
  extra: T & { readonly [K in keyof T as K extends number | `${number}` ? K : never]: never },
): IconSet<BaseIconId | (keyof T & string)>;

const ICON_STROKES: { readonly light: 1.5; readonly regular: 1.75; readonly bold: 2.25 };
type IconStroke = keyof typeof ICON_STROKES;

type IconSvgAttribute = readonly [name: string, value: string];   // SVG's own names: "stroke-width"
interface IconSvgElement { readonly tag: "path" | "circle"; readonly attributes: readonly IconSvgAttribute[] }
interface IconDrawing { readonly attributes: readonly IconSvgAttribute[]; readonly elements: readonly IconSvgElement[] }
interface IconPaint { readonly stroke: IconStroke; readonly color?: string }   // color: default "currentColor"
function iconDrawing(glyph: IconGlyph, paint: IconPaint): IconDrawing;

interface IconSvgOptions extends IconPaint {
  readonly size?: number | string;   // width and height; default 24
  readonly title?: string;           // accessible name; without one the icon is aria-hidden
  readonly className?: string;
  readonly xmlns?: boolean;          // default true
}
function iconSvg(glyph: IconGlyph, options: IconSvgOptions): string;

// @keel-kit/icons/lucide
function fromLucide(node: readonly (readonly [tag: string, attrs: Readonly<Record<string, string | number | undefined>>])[]): IconGlyph;
```

`iconDrawing` owns how a glyph is drawn, as SVG attributes: a `viewBox` of `0 0 24 24`, no fill, a
`currentColor` stroke at the weight of the theme's `IconStroke`, round caps and joins. A shape with
`fill: "current"` is filled with the colour and not stroked, so dots keep their size at every weight. The
renderers draw from it; `iconSvg` writes it as one string for every place without a renderer.

```ts
import { BASE_ICONS, iconSvg } from "@keel-kit/icons";

iconSvg(BASE_ICONS.add, { stroke: "regular" });
// <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none"
//   stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"
//   aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>        (one line in the output)
```

- The stroke weight is required: the theme picks it, and the helper has no theme to default from.
- `currentColor` takes the colour of the surrounding text. Where nothing is inherited (an image file, an email,
  a favicon), pass `color`: a hex colour, a keyword or a colour function such as `rgb(…)` or `oklch(…)`. In SVG
  inline in a page, `color` may also be a CSS variable from the tokens, such as `var(--ui-color-accent)`, with an
  optional fallback that is itself one of these colours: `var(--ui-color-accent, #0a7)`. A variable resolves
  only where the page's CSS defines it, so a file or an email needs a plain colour.
- Icons are decorative by default: `aria-hidden="true"`, and the control that holds the icon names itself. A
  `title` makes the icon an image with that name (`role="img"`, `aria-label` and a `<title>` element).
- `xmlns` is written unless `xmlns: false`: a file or a data URL needs it, inline SVG in HTML does not.
- The output is deterministic, for snapshots: attributes always in the same order, numbers in their shortest
  form. The title and class are escaped.
- Every misuse throws one `RangeError` that names the argument or option, what it must be and the value it got,
  for example `icon: size must be a number greater than 0 or a length such as "1em", but got NaN`. That covers a
  missing glyph (`BASE_ICONS[id]` with a misspelt id), a glyph whose grid is not 24 or that has no shapes, a
  malformed shape (a number that is not finite, a radius that is not positive, path data that does not parse,
  an unknown fill), an unknown stroke, a colour or size outside the forms above, an empty title, and a character
  XML does not allow. The `icon-set` contract rejects the same glyphs, so a set that passes it always draws.

```ts
import { defineIcons } from "@keel-kit/icons";
import { fromLucide } from "@keel-kit/icons/lucide";
import { GitBranch } from "lucide";

export const appIcons = defineIcons({
  branch: fromLucide(GitBranch),
  dot: { grid: 24, shapes: [{ circle: [12, 12, 3], fill: "current" }] },
});
// appIcons.ids: the 49 base ids, then "branch", "dot"
```

- `defineIcons` lists the base ids first, then the extra ids in written order. An extra id that names a base id
  redraws it, and the base id keeps its place. An id that reads as a number is a type error: JavaScript lists
  such keys first and ascending, so from untyped code it comes before the other extra ids.
- `fromLucide` turns lucide's `rect`, `line`, `ellipse`, `polyline` and `polygon` into paths and keeps `path`
  and `circle`. Any other element, a missing or non-numeric attribute, a size or radius that is not positive, a
  negative corner radius, or a fill other than `none` or `currentColor` throws `InvariantError`. It does not
  import lucide; pass it a node from lucide's exports.
- lucide strokes every child with its root's 2-unit stroke, filled children too. A filled circle therefore
  becomes `fill: "current"` with its radius grown by half the stroke (half its own `stroke-width` when it sets
  one), so it keeps lucide's drawn size. A filled child with `stroke="none"` keeps its outline. Any other
  filled shape that is stroked throws `InvariantError`.

## Seams

The project's extra glyphs, passed to `defineIcons`. `./testing` holds the contract every set must pass; there
is no fake, because a set is data.

```ts
const iconSetContract: Contract<IconSet<string>>;
function describeIconSetConformance(make: () => IconSet<string> | Promise<IconSet<string>>, api: TestApi, o?: RunOptions): void;
```

```ts
import { vitestApi } from "@keel-kit/contract-kit/vitest";
import { describeIconSetConformance } from "@keel-kit/icons/testing";
import { appIcons } from "../src/icons.ts";

describeIconSetConformance(() => appIcons, vitestApi, { label: "app icons" });
```

Cases: every id is listed once; every id has a glyph and every glyph an id; every glyph is on the 24 grid with
at least one shape; every shape is a path or a circle and every path parses and draws (SVG's separators only; a lone moveto draws
nothing); every shape stays inside the grid;
no two ids share identical shapes. Each case lists all offenders by id, malformed glyphs and shapes from untyped
code included; an inherited property such as `constructor` is not a glyph. The contract's id is `icon-set`.

A set that passes the contract renders with `iconDrawing` and `iconSvg` at every stroke weight: the cases check
everything the helpers check, so the contract has no separate rendering case.

"Inside the grid" bounds a shape's geometry, not the ink of its stroke: `M0 12H24` passes, though a renderer
clips half its stroke. The contract cannot check the stroke, because the theme picks the weight after the set is
closed. The base set keeps every shape 1.5 units clear of the edge, room for the boldest stroke
(`ICON_STROKES.bold / 2` is 1.125), and the package's own tests check that. A project's glyphs are not held to
it: keep each shape at least half the boldest stroke you draw it with from the edge. lucide's icons keep 1 unit
clear, half of their own 2-unit stroke.

## Testing

- `test/icons.contract.test.ts` runs the contract against the base set, a project set and every lucide icon
  converted with `fromLucide`.
- `test/svg.test.ts`: `iconSvg` against hand-written SVG for `add`, `clock` and `error`; every option; escaping
  and every `RangeError`; `iconDrawing`'s attributes; every base glyph and every lucide glyph renders at every
  weight.
- `test/icons.test.ts`: `defineIcons` ordering, a redrawn base id and the numeric-id type error; each contract
  case fails, alone, on a set planted to break it; the path parser's curve and arc extremes (quadratic, S and T
  reflections, both cubic roots, scaled and rotated arcs), compact numbers and flags, bare movetos, and rejected
  input; every base glyph keeps 1.5 units clear of the edge, while the contract passes a path on the edge;
  `fromLucide` conversions, filled circles and its InvariantErrors; every direction of `arrow` and `chevron`;
  contract-kit stays an optional peer, out of the runtime dependencies.

## Lessons

- The set is closed. Adding an id is a design decision with a glyph behind it; a theme changes the stroke
  weight, never the set, so an id reads the same in every theme.
- Icons are decorative and hidden from assistive technology; the control that holds one names itself.
- Ids name the action or object, not a product's feature. Product words belong in a project's own set.
- Glyph data lives outside any DOM file, so every renderer draws the same data.
- The rule that turns a glyph into SVG attributes has one owner, `iconDrawing`. An email or a favicon that
  writes its own SVG lines drifts from the renderers.
- Two ids drawn identically are a mistake that hides in a long list; the kit rejects twins. lucide itself has
  one such pair, which its own test excludes by name.
- Every direction gets its own glyph (`arrow-down` beside `arrow-up`, `chevron-left` beside `chevron-right`);
  mirroring a glyph at the call site breaks in right-to-left layouts and is easy to forget.
- Checking a path against the grid needs the exact extremes of its curves and arcs. Control points can sit
  outside the grid while the drawn curve stays inside.
- Dots drawn as a zero-length stroke grow and shrink with the stroke weight. A filled circle keeps its size.
  A converted dot keeps the size its source drew, stroke included.
- A path parser that is looser than the browser passes glyphs that render blank: a doubled comma or a
  non-breaking space stops the browser at that point.
