# @keel-kit/figures

## Purpose

Small figures for reports and dashboards, drawn in the project's own colours. A figure is plain data: shapes with
positions. A browser or phone app draws the shapes itself; a server, a file or a PDF takes them as one SVG string.
Nothing here needs a DOM.

Charts inside an editable workbook or slide belong to `report-ui`.

## Install

```sh
pnpm add @keel-kit/figures @keel-kit/metrics @keel-kit/base @keel-kit/result @keel-kit/tokens zod
pnpm add @keel-kit/theme     # only to take the colours from a Keel theme
```

Pin exact versions in applications. Node 22.18 or newer. Only the peers need zod; this package does not import it.

| Entry | Platform | Imports |
|---|---|---|
| `@keel-kit/figures` | neutral | `@keel-kit/base`, `@keel-kit/metrics`, `@keel-kit/result/invariant`, `@keel-kit/tokens` |

## API

| Figure | Shows |
|---|---|
| `rateRows(rows, o)` | One rate per row with its base, its interval and its change against an earlier one |
| `rateGroups(rows, o)` | Rates of one to three groups, such as versions, on one scale with the counts beside them |
| `differenceRows(rows, o)` | Differences with their intervals around a zero line |
| `rateTrend(periods, o)` | One rate per period, with the range that the periods before it let expect |
| `spreadRows(rows, o)` | How times are spread: a small distribution per group, its median, middle half and 9 in 10 |
| `shareCurve(groups, o)` | The share of cases over time: answered within, or still open after |
| `conversationStrip(conversation, o)` | One conversation: a lane for each voice and one for the steps, with silences and marks |
| `voiceStrip(conversation, o)` | One conversation in one lane, made to be stacked on a shared clock |
| `conversationOverview(groups, o)` | Many conversations, one thin row each, from the start or lined up at a mark |

Use one of them or all; none needs another. Every one takes its data and one object with `paint`, `width`, `label` (the
text alternative), an optional `measure` and `labels`: all words and number formats, in any language. Only
the times under a strip or overview are fixed, as `0:15`. They read data in
the forms of [`metrics`](../metrics/README.md).

```ts
import { figureSvg, rateGroups, tokenPaint } from "@keel-kit/figures";
import { resolveChartLines, resolveTheme } from "@keel-kit/theme";
import { themePreset } from "@keel-kit/theme/authoring";

const look = resolveTheme(themePreset("clay"), "light", "desktop");
const svg = figureSvg(
  rateGroups(
    [
      { label: "Answers in full", note: "questions", rates: [{ k: 21, n: 40 }, { k: 31, n: 38 }] },
      { label: "Avoids long silences", note: "conversations", rates: [{ k: 25, n: 36 }, { k: 33, n: 36 }] },
    ],
    {
      paint: tokenPaint(look.tokens, resolveChartLines(look)),
      width: 720,
      label: "The new version answers more questions in full and leaves fewer long silences.",
      groups: ["Today", "New version"],
      interval: true,
      labels: { count: (r) => `${r.k} of ${r.n}`, percent: (v) => `${Math.round(v * 100)} %`, empty: "no data", interval: "95 % range" },
    },
  ),
);
```

- **Width is an input.** Draw for the width the figure is shown at, such as 360 for a phone and the column width for
  paper, instead of scaling. Below 480 px the layout changes. The smallest is 240.
- **No label is dropped.** Long names wrap. What has no room on an axis, or no time, is listed below it. Only the times of
  an axis and the periods of `rateTrend` are thinned out; the last period is always named and each one is in `hits`.
- **`interval`** in `rateGroups` and `shareCurve` adds ranges without moving anything, so a page can switch between two
  drawings. Give `labels.interval` to both, so that their heights match too. `rateRows` draws ranges unless it is `false`.
- **Changes** are called clear only when they still are among all rows of the figure. When a page shows more, compare
  everything in one `compareRates` or `rateTable` and give each row its `comparison`, in `rateRows` as in
  `differenceRows`. Otherwise two figures can disagree. `better` says which direction is good news; without it a change
  has no colour.
- **Trend.** The usual range begins after 8 earlier periods; pass older ones as `history` to have it sooner. A period
  outside it is ringed and named in the legend. Up to 1 in 20 is so by chance, so it is worth a look and no proof. Every
  period counts as an earlier one for the next, so a lasting change is ringed only at first and then becomes the usual.
  Give the first period after a known change its `change`, such as "new version": a line marks it and the range begins
  anew.
- **Spread.** `summary` can get `Infinity` when it never happened in many cases. Give that words of its own.
- **One scale for two figures.** `differenceRows` takes the ends of its scale as `scale`, `rateRows`, `rateGroups` and `rateTrend`
  as `upTo`. A value beyond them widens the scale, so choose ends that hold both figures.
- **Rounding.** 94 % and 63 % can differ by 30 points, because each number is rounded alone. `labels.points` gets the
  comparison as its second argument, so a page can take the difference of its rounded shares instead.
- **Shared clock.** Give several `voiceStrip` drawings the same `clock` and width, and each its `zero`, such as the time of
  the goodbye. `axis: false` leaves out the times of all but the last. `loudness` gives the bars heights.
- **Not known is never drawn as silence.** Strips mark silences when `silence` is given. When speech may be missing they
  say so in the words of `labels.unmeasured`, also without `silence`. In `conversationOverview` such a stretch is a thin
  line, as is everything after a mark of `until`, such as a handover. With `until`, conversations need their `marks`, and
  `[]` when there were none.
- **Groups** keep their colour and shape by position: give them in the same order in every figure of a page. A figure of
  one group takes its place as `group`, from 0. `conversationStrip` gives each speaker a colour unless `lead` names one.

### Options and words of each figure

All take `paint`, `width`, `label`, `measure?` and `labels`. What ends in `()` is a function, `?` may be left out.

| Figure | Options | Labels |
|---|---|---|
| `rateRows` | `interval?` `upTo?` `group?` | `base()` `percent()` `points()` `unclear` `empty` `now` `before` `interval` |
| `rateGroups` | `groups` `interval?` `upTo?` | `count()` `percent()` `empty` `interval?` |
| `differenceRows` | `scale?` | `points()` `unclear` `empty` |
| `rateTrend` | `history?` `group?` `upTo?` | `base()` `percent()` `value` `expected` `unusual` `empty` |
| `spreadRows` | `upTo` | `summary()` `seconds()` `axis` `cases` `median` `middle` `most` `later()` `empty` |
| `shareCurve` | `shows` `upTo` `limit?` `interval?` | `percent()` `seconds()` `axis` `empty` `limit?` `interval?` |
| `conversationStrip` | `lead?` `group?` `silence?` `seconds?` | `speakers` `steps` `seconds()` `marks?` `outcomes` `silence` `undated` `unmeasured()` |
| `voiceStrip` | `lead` `group?` `zero?` `clock?` `axis?` `silence?` `loudness?` | `speakers` `seconds()` `marks?` `silence` `undated` `unmeasured()` |
| `conversationOverview` | `lead` `mark?` `aligned?` `until?` | `lead` `others` `quiet` `unknown` `axis` `mark?` `leftOut()` |

```ts
import { conversationStrip, type FigurePaint } from "@keel-kit/figures";
import type { Conversation } from "@keel-kit/metrics/conversation";

declare const conversation: Conversation;
declare const paint: FigurePaint;

const strip = conversationStrip(conversation, {
  paint,
  width: 720,
  label: "The assistant is silent for 6 seconds during the look-up.",
  silence: { atLeast: 3 },
  labels: {
    speakers: { assistant: "Assistant", caller: "Caller" },
    steps: "Steps",
    seconds: (s) => `${s.toFixed(1)} s`,
    marks: { goodbye: { text: "Goodbye" }, fault: { text: "Wrong answer", tone: "danger" } },
    outcomes: { refused: "nothing found", failed: "failed", unknown: "result not known" },
    silence: "silence",
    undated: "time not known",
    unmeasured: () => "Some speech is missing, so a gap may not be a silence",
  },
});
console.log(strip.height);
```

### Format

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
function checkPaint(paint: FigurePaint): { issues: readonly PaintIssue[]; unchecked: readonly string[] };

interface FigureDrawing { width: number; height: number; label: string; nodes: readonly FigureNode[]; hits: readonly FigureHit[] }
type FigureNode =   // tag decides which attributes are required; text only for "text"
  | { tag: "rect" | "line" | "circle" | "path"; attributes: { … } & FigureStyle }
  | { tag: "text"; attributes: { x; y; fontFamily; fontSize; fontWeight?; textAnchor? } & FigureStyle; text: string };
interface FigureStyle { fill?; stroke?; strokeWidth?; strokeLinecap?; strokeLinejoin?; strokeDasharray?; opacity? }
interface FigureHit { id: string; x: number; y: number; width: number; height: number; label: string;
  conversation?: string; time?: { from: number; to: number } }   // seconds of that conversation
function figureSvg(drawing: FigureDrawing): string;
```

A figure of your own is a function that returns the same form:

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
  light or dark mode. It is made for raised surfaces, such as a card: on the plain page a silence can vanish in dark
  mode. Without such a page, for example in a file of its own, everything is black.
- A project without Keel themes writes the object by hand, with hex colours or CSS variables. A hex colour read from a
  file is a plain string to TypeScript; `parseHex` in `@keel-kit/tokens` checks it and gives the right type.
- `checkPaint` reports fixed colours that are hard to read or too close to each other. CSS variables are listed as
  `unchecked`; check the values behind them.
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

`hits` are the places a page attaches tooltips, switches or sound to. They are not drawn. In figures of conversations they
carry the conversation's `id` and the seconds they stand for, so a page can play the sound of that stretch. The first
one of a `voiceStrip`, `conversation`, is its whole visible stretch: take a playhead's place from it, not from the clock,
because the strip keeps its edges free. `label` is the text
alternative of the whole figure and is written as `aria-label`.

`figureSvg` rounds positions to 0.01 px, writes path data as given, escapes every text and replaces characters that XML does not allow. The same
drawing gives the same string. A position that is not a finite number throws `InvariantError`.

## Seams

Paint and width come in as arguments. The package reads no theme, no clock and no document on its own.

## Testing

The figure tests check that every label appears at four widths, that ranges move nothing, that strips line up and that
colours are only used with words. `test/figures.contract.test.ts` compares one drawing with its exact string, and checks that every variable of
`variablePaint` is defined by a theme's page CSS.

## Lessons

- Estimated text is wider than real text. A gap too wide is harmless, a cut label is not. Pass `measure` for exact ones.
- Two marks at the same value hide each other. They move apart instead.
- A figure that knows one small paint object works in any project. One that reads a theme works only in Keel's.
- The general series colours of a theme are the same in every Keel preset. The chart lines are not, so paint takes those.
- One control character in a label breaks a whole SVG file, although a browser page would show it.
