# @keel-kit/report-page

## Purpose

Lay out a finished report as one HTML file that works offline and prints well. The parts are free to combine: use the ones a report needs, in any order, or only some of them inside a page of your own. The look comes from the theme. Editable reports with comments and approvals belong to [documents](../documents/README.md) and [report-ui](../report-ui/README.md).

## Install

Install `@keel-kit/report-page` and its peers `@keel-kit/base`, `@keel-kit/device`, `@keel-kit/result`, `@keel-kit/theme` and `@keel-kit/ui-contracts` at matching exact versions, with the [peers of theme](../theme/README.md#install). The package is platform-neutral and needs no renderer.

## API

```ts
import { figureFrame, foldOut, grid, headline, notes, reportFile, section, trusted, verdict } from "@keel-kit/report-page";
import { paper } from "@keel-kit/theme/fixtures";

const html = reportFile({
  theme: paper,
  lang: "en",
  paper: { format: "A4" },
  title: "Two weeks at the bakery",
  facts: [{ key: "Period", value: "1 to 14 March" }],
  lead: [
    verdict("Mornings sell out. Afternoons do not."),
    grid({ columns: 2, children: [
      headline({ label: "Sold before noon", value: "82%", base: "of 1,240 loaves" }),
      headline({ label: "Left at closing", value: "6%", base: "of 1,240 loaves", delta: "−2 points", deltaTone: "positive" }),
    ] }),
  ],
  children: [
    section({ title: "Through the day", children: figureFrame({
      title: "Loaves per hour",
      figure: trusted('<svg viewBox="0 0 40 10" width="400" role="img" aria-label="Falling"><path d="M0 1 40 9" stroke="var(--ui-chart-1)"/></svg>'),
    }) }),
    foldOut({ title: "Every day", print: "omit", children: "Monday to Sunday, twice." }),
    notes({ title: "How we counted", items: ["Orders by phone are left out."] }),
  ],
});
console.log(html.length);
```

| Part | Holds |
|---|---|
| `verdict` | The answer in one or two sentences. |
| `headline` | One number with its base, which is required, and an optional change. |
| `section` | A title, one line of description, a legend beside it and content, in a frame at the top level. With an `id` it appears in the contents list. |
| `groups` | What is being compared, each group with the colour and shape its figures use. |
| `grid`, `card` | Columns that become one on a phone, and a framed group. |
| `keyValue`, `table` | Pairs, and a table whose rows become blocks on a phone. Rows with the same `group` share a heading. Its header repeats on every printed page. |
| `figureFrame` | A title, legend, drawing, caption and source. Pass `narrow` and `paper` drawings so that labels are never shrunk. |
| `tabs` | The same view for several cases, up to 12. `print` says whether paper shows `all` of them or the `chosen` one. |
| `toggle` | Two versions of one view behind a tick box, such as a figure with and without ranges. |
| `listening` | Drawn strips with the words below, and sound where there is some. |
| `foldOut` | Detail on demand. `print` says what paper shows: `open`, `omit` or `appendix`. |
| `notes` | What was looked at, how it was counted and the limits. |

Strings are text and are escaped. `trusted` inserts markup as it is, so give it only what your own code wrote, such as `trusted(figureSvg(drawing))` with a drawing from [figures](../figures/README.md). Its `variablePaint` follows the page's light and dark colours. A part's words are finished text in the reader's language: the package has none of its own.

`reportFile` returns the whole file. Its content policy blocks every request, so pass images and sound as data URLs. It follows the system's light or dark mode unless `mode` names one. `modeSwitch` adds a button and a small script. Tabs, tick boxes and fold-outs work without one. `lead` stands before the contents list, which appears when `contentsTitle` is given.

For a page of your own, place `reportBody(options)` in it and add `REPORT_CSS`. The styles read the theme's custom properties, including `--ui-chart-1` to `--ui-chart-3`. `themeCss(theme)` writes them where the page has none.

### Sound

`listening` puts strips one below the other. Each has a name, a drawing and the words with their seconds. A strip with `sound` also gets a small button, and pressing the strip or a line of the words plays from there. One sound plays at a time. Without a script, and on paper, the strips and the words remain.

`from` and `to` of a strip say where on the drawing the sound starts and ends, as fractions of its width. With `voiceStrip` from [figures](../figures/README.md) the start is `(-zero - clock.from) / (clock.to - clock.from)`, and the end adds `seconds / (clock.to - clock.from)`. `reportFile` accepts only data URLs and adds `LISTEN_SCRIPT` when a part holds sound. A page of your own runs that script once after the report. Nothing plays by itself.

A voice is personal data and a file can be passed on. Put a real person's voice or words into a report only with a reason to, and never by default.

### Print

Paper always uses the light colours. Headline numbers, figures, cards and table rows are not split, and a heading stays with what follows. Draw a figure's `paper` version at `paperWidth({ format: "A4" })`, 604 pixels for a column of 160 mm.

Size, margins, running title and page number come from the page's own styles, in the print dialog and in a PDF. With [browser's PDF renderer](../browser/README.md#pdf-and-sidecar) pass `paper: "css"` and no `footer`, or the number appears twice.

With `print: "appendix"` the content is in the file twice, once for the screen and once for paper. Give it no element ids, and set `appendixTitle`.

## Seams

None. Every function returns a string or a part and reads no clock, network or DOM.

## Testing

Compare the text a report contains, not its markup. Look at the printed pages of a real report before sending it, because a tall figure or a long table decides where a page ends.

## Lessons

A closed fold-out prints as an empty line unless the stylesheet opens it, so each one has to say what paper shows.

A share of all conversations and a share of the finished ones can differ widely, so `headline` does not accept a number without its base.

A drawing scaled down for a phone or for paper keeps its shape and loses its labels. Draw it again at the other width.
