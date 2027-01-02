# @keel-kit/figures

## Purpose

Small figures for reports and dashboards, drawn in the project's own colours. A figure is plain data: shapes with
positions. A browser or phone app draws the shapes itself; a server, a file or a PDF takes them as one SVG string.
Nothing here needs a DOM.

This version has the drawing format, the string and the paint. The figures that build on them are described in the
[design](../../docs/design/design-foundation.md#figures).

Charts inside an editable workbook or slide belong to `report-ui`.

## Install

```sh
pnpm add @keel-kit/figures @keel-kit/base @keel-kit/result @keel-kit/tokens zod
pnpm add @keel-kit/theme     # only to take the colours from a Keel theme
```

Pin exact versions in applications. Node 22.18 or newer. Only the peers need zod; this package does not import it.

| Entry | Platform | Imports |
|---|---|---|
| `@keel-kit/figures` | neutral | `@keel-kit/base`, `@keel-kit/result/invariant`, `@keel-kit/tokens` |

## API

```ts
type Ink = `#${string}` | `var(--${string})`;
type FigureTone = "success" | "warning" | "danger";
interface FigurePaint {
  ground: Ink; text: Ink; muted: Ink; line: Ink; quiet: Ink;   // quiet: a neutral fill
  series: readonly [Ink, Ink, Ink];
  tone: Record<FigureTone, Ink>;
  font: string;
  radius: number;
}
function tokenPaint(tokens: Tokens, lines: ChartLines): FigurePaint;       // fixed colours of one mode
function variablePaint(tokens: Pick<Tokens, "radius">): FigurePaint;       // the theme's CSS variables

interface FigureDrawing { width: number; height: number; label: string; nodes: readonly FigureNode[]; hits: readonly FigureHit[] }
type FigureNode =   // tag decides which attributes are required; text only for "text"
  | { tag: "rect" | "line" | "circle" | "path"; attributes: { … } & FigureStyle }
  | { tag: "text"; attributes: { x; y; fontFamily; fontSize; fontWeight?; textAnchor? } & FigureStyle; text: string };
interface FigureStyle { fill?; stroke?; strokeWidth?; strokeLinecap?; strokeLinejoin?; strokeDasharray? }
interface FigureHit { id: string; x: number; y: number; width: number; height: number; label: string }
function figureSvg(drawing: FigureDrawing): string;
```

```ts
import { type FigureDrawing, type FigurePaint, figureSvg, tokenPaint } from "@keel-kit/figures";
import { resolveChartLines, resolveTheme } from "@keel-kit/theme";
import { themePreset } from "@keel-kit/theme/authoring";

const theme = resolveTheme(themePreset("clay"), "light", "desktop");
const paint = tokenPaint(theme.tokens, resolveChartLines(theme));

function share(label: string, value: number, p: FigurePaint, width: number): FigureDrawing {
  return {
    width,
    height: 40,
    label: `${label}: ${Math.round(value * 100)} %`,
    nodes: [
      { tag: "text", attributes: { x: 0, y: 12, fontFamily: p.font, fontSize: 12, fill: p.text }, text: label },
      { tag: "rect", attributes: { x: 0, y: 20, width, height: 12, rx: p.radius, fill: p.quiet } },
      { tag: "rect", attributes: { x: 0, y: 20, width: width * value, height: 12, rx: p.radius, fill: p.series[0] } },
    ],
    hits: [{ id: "value", x: 0, y: 20, width: width * value, height: 12, label }],
  };
}
console.log(figureSvg(share("Answered within 2 s", 0.62, paint, 240)));   // <svg xmlns=…>…</svg>
```

### Paint

- `tokenPaint` gives fixed colours for one mode. Use it for files, mail, PDFs, images and phone apps. For React
  Native replace the CSS font list with the native name: `{ ...paint, font: toNativeTokens(tokens).fonts.text }`.
- `variablePaint` names the CSS variables that a Keel theme defines on its page, so one drawing follows the reader's
  light or dark mode. Without such a page, for example in a file of its own, everything is black.
- A project without Keel themes writes the object by hand, with hex colours or CSS variables. A hex colour read from a
  file is a plain string to TypeScript; `parseHex` in `@keel-kit/tokens` checks it and gives the right type.
- Status colours always come with a shape and a label. A chart colour can look close to a status colour.

### Drawing it yourself

Attributes carry the names React and React Native use. In React the nodes need no translation:

```ts
import type { FigureDrawing } from "@keel-kit/figures";
import { createElement, type ReactElement } from "react";

export const Figure = ({ width, height, label, nodes }: FigureDrawing): ReactElement =>
  createElement(
    "svg",
    { role: "img", "aria-label": label, width, height, viewBox: `0 0 ${width} ${height}` },
    nodes.map((n, i) => createElement(n.tag, { key: i, ...n.attributes }, n.text)),
  );
```

`hits` are the places a page attaches tooltips, switches or sound to. They are not drawn. `label` is the text
alternative of the whole figure and is written as `aria-label`.

`figureSvg` rounds positions to 0.01 px, writes path data as given, escapes every text and replaces characters that XML does not allow. The same
drawing gives the same string. A position that is not a finite number throws `InvariantError`.

## Seams

Paint and width come in as arguments. The package reads no theme, no clock and no document on its own.

## Testing

`test/figures.contract.test.ts` compares one drawing with its exact string, and checks that every variable of
`variablePaint` is defined by a theme's page CSS.

## Lessons

- A figure that knows one small paint object works in any project. One that reads a theme works only in Keel's.
- The general series colours of a theme are the same in every Keel preset. The chart lines are not, so paint takes those.
- One control character in a label breaks a whole SVG file, although a browser page would show it.
