import { type FigureNode, figureSvg, variablePaint } from "@keel-kit/figures";
import { resolveTheme } from "@keel-kit/theme";
import { paper } from "@keel-kit/theme/fixtures";
import {
  card,
  figureFrame,
  foldOut,
  grid,
  headline,
  keyValue,
  notes,
  paperWidth,
  type ReportOptions,
  section,
  table,
  trusted,
  verdict,
} from "../src/index.ts";

const ROWS = [
  ["Opening hours stated correctly", 46, 88],
  ["Ends the conversation after the goodbye", 31, 64],
  ["Asks for the member number first", 58, 79],
  ["Hands over when asked", 90, 92],
] as const;

const PAINT = variablePaint({ radius: resolveTheme(paper, "light", "desktop").tokens.radius });

/** Two dots per row on a percent axis. */
function drawing(width: number) {
  const narrow = width < 480;
  const left = narrow ? 8 : 300;
  const right = width - 24;
  const step = narrow ? 56 : 40;
  const x = (v: number) => left + ((right - left) * v) / 100;
  const text = { fontFamily: PAINT.font, fontSize: 13, fill: PAINT.text };
  const nodes = ROWS.flatMap(([label, a, b], i): FigureNode[] => {
    const y = i * step + (narrow ? 38 : 22);
    const at = narrow ? { x: left, y: y - 16 } : { x: 0, y: y + 4 };
    const before = { cx: x(a), cy: y, r: 6, fill: PAINT.ground, stroke: PAINT.series[1] };
    return [
      { tag: "text", attributes: { ...text, ...at }, text: label },
      { tag: "line", attributes: { x1: left, x2: right, y1: y, y2: y, stroke: PAINT.line } },
      {
        tag: "line",
        attributes: { x1: x(a), x2: x(b), y1: y, y2: y, stroke: PAINT.muted, strokeWidth: 2 },
      },
      { tag: "circle", attributes: { ...before, strokeWidth: 2 } },
      { tag: "circle", attributes: { cx: x(b), cy: y, r: 6, fill: PAINT.series[0] } },
    ];
  });
  const label = ROWS.map(([name, a, b]) => `${name}: ${a}% before, ${b}% after`).join(". ");
  const height = ROWS.length * step + 10;
  return trusted(figureSvg({ width, height, label, nodes, hits: [] }));
}

const PAPER = { format: "A4" } as const;

export const sample: ReportOptions = {
  title: "Library line: the new version against the old one",
  subtitle: "What changed for people who call",
  facts: [
    { key: "Period", value: "1 to 14 March" },
    { key: "Conversations", value: "240" },
    { key: "Source", value: "invented example" },
  ],
  logo: trusted(
    '<svg viewBox="0 0 120 32" width="120" height="32" role="img" aria-label="Sample"><rect width="32" height="32" rx="8" fill="var(--ui-color-accent-fill)"/><text x="42" y="22" font-size="18" font-weight="600" fill="var(--ui-color-fg)" font-family="var(--ui-font-display)">Sample</text></svg>',
  ),
  contentsTitle: "Contents",
  appendixTitle: "Appendix",
  lead: [
    verdict(
      "The new version gets opening hours right almost twice as often. It still leaves one line in three open after the goodbye.",
    ),
    grid({
      columns: 3,
      children: [
        headline({
          label: "Right opening hours",
          value: "88%",
          delta: "+42 points",
          deltaTone: "positive",
          base: "of 52 questions about opening hours",
        }),
        headline({
          label: "Line closed after the goodbye",
          value: "64%",
          delta: "+33 points",
          deltaTone: "positive",
          base: "of 118 conversations with a goodbye",
        }),
        headline({
          label: "Replies over 3 seconds",
          value: "11%",
          delta: "+2 points",
          deltaTone: "negative",
          base: "of 1,904 replies",
        }),
      ],
    }),
  ],
  children: [
    section({
      id: "points",
      title: "Results on the four points",
      description: "Share of conversations that went as wished.",
      children: figureFrame({
        title: "Before and after",
        legend: ["○ Before", "● After"],
        figure: drawing(840),
        narrow: drawing(330),
        paper: drawing(paperWidth(PAPER)),
        caption: "Each share is measured on the conversations where the point came up.",
        source: "Source: invented example, 1 to 14 March.",
      }),
    }),
    section({
      id: "numbers",
      title: "The numbers behind it",
      children: [
        table({
          label: "Share per point, before and after",
          columns: [
            { id: "point", label: "Point" },
            { id: "before", label: "Before", align: "end" },
            { id: "after", label: "After", align: "end" },
            { id: "base", label: "Conversations", align: "end" },
          ],
          rows: ROWS.map(([label, a, b], i) => ({
            id: String(i),
            cells: { point: label, before: `${a}%`, after: `${b}%`, base: String(52 + i * 22) },
          })),
        }),
        grid({
          columns: 2,
          children: [
            card({
              title: "Severe",
              subtitle: "3 conversations",
              children: "The wrong closing time was given and the caller came too late.",
            }),
            card({
              title: "Medium",
              subtitle: "9 conversations",
              children: keyValue({
                items: [
                  { key: "Repeated greeting", value: "6" },
                  { key: "Asked twice", value: "3" },
                ],
              }),
            }),
          ],
        }),
      ],
    }),
    section({
      id: "detail",
      title: "Detail",
      children: [
        foldOut({
          title: "How a question about opening hours went",
          print: "open",
          children: [
            "Caller: “Are you open on Sunday?”",
            "Assistant: “Yes, from ten to two.” <not markup>",
          ],
        }),
        foldOut({
          title: "Every conversation",
          print: "appendix",
          children: table({
            label: "All conversations",
            columns: [
              { id: "n", label: "Conversation" },
              { id: "s", label: "Length", align: "end" },
              { id: "e", label: "Ending" },
            ],
            rows: Array.from({ length: 70 }, (_, i) => ({
              id: String(i),
              cells: {
                n: `No. ${i + 1}`,
                s: `${40 + ((i * 37) % 200)} s`,
                e: i % 3 ? "caller hung up" : "assistant ended",
              },
            })),
          }),
        }),
        foldOut({ title: "Only on screen", print: "omit", children: "This line must not print." }),
      ],
    }),
    notes({
      title: "How we counted",
      items: [
        "Conversations in which the caller never spoke are left out (38).",
        "The two periods were compared as they came, without matching callers.",
      ],
    }),
  ],
};
