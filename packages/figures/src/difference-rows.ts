// Differences of rates with their intervals around a zero line, one row per comparison.
import type { Comparison } from "@keel-kit/metrics";
import type { FigureDrawing } from "./drawing.ts";
import { canvas, type FigureFrame, round, type TextStyle } from "./frame.ts";

export interface DifferenceRow {
  readonly label: string;
  /** From `compareRates` or `rateTable`, where comparisons that are read together are corrected together. */
  readonly comparison: Comparison;
  /** Which direction is good news. Without it a change is shown without judgement. */
  readonly better?: "up" | "down";
}

export interface DifferenceLabels {
  /** A difference of shares with its sign, such as "+4 points". Also used for the scale. */
  readonly points: (difference: number) => string;
  /** When a change cannot be told from chance, such as "no clear change". */
  readonly unclear: string;
  /** When one of the bases is empty, such as "no data". */
  readonly empty: string;
}

export interface DifferenceRowsOptions extends FigureFrame {
  readonly labels: DifferenceLabels;
}

const NAME: TextStyle = { size: 14, weight: 500 };
const WORDS: TextStyle = { size: 13 };
const SCALE = 220;

/** A filled mark is a clear change, a ring one that chance can explain. The words beside it say so too. */
export function differenceRows(
  rows: readonly DifferenceRow[],
  o: DifferenceRowsOptions,
): FigureDrawing {
  const { paint: p, width, labels } = o;
  const draw = canvas(o);
  const { narrow, widthOf } = draw;
  const words = rows.map(({ comparison: c }) => {
    if (!c.difference) return labels.empty;
    const by = labels.points(c.difference.by);
    return c.distinguishable ? by : `${by}, ${labels.unclear}`;
  });
  const wordsWidth = Math.max(0, ...words.map((w) => widthOf(w, { ...WORDS, weight: 500 })));
  const beside = Math.min(width * 0.3, Math.max(0, ...rows.map((r) => widthOf(r.label, NAME))));
  // Beside each other only when the scale keeps enough room for short intervals.
  const wide = !narrow && width - beside - wordsWidth - 56 >= SCALE;
  const nameWidth = wide ? beside : width;
  // The scale reaches the widest interval on both sides, in steps of ten points.
  const reach = Math.max(
    0.1,
    ...rows.flatMap(({ comparison: { difference: d } }) => (d ? [-d.low, d.high] : [])),
  );
  const end = Math.min(1, Math.ceil(reach * 10 - 1e-9) / 10);
  const x0 = wide ? nameWidth + 28 : 8;
  const x1 = wide ? width - wordsWidth - 28 : width - 8;
  const x = (v: number): number => (x0 + x1) / 2 + (v / end) * ((x1 - x0) / 2);

  // Long units wrap, each in its third of the scale.
  const third = wide ? Math.min((x1 - x0) / 2, 2 * x0, 2 * (width - x1)) : width / 3;
  let top = 22;
  for (const [v, anchor] of [
    [-end, wide ? "middle" : "start"],
    [0, "middle"],
    [end, wide ? "middle" : "end"],
  ] as const)
    draw.wrap(labels.points(v), third - 8).forEach((t, i) => {
      draw.text(x(v), 12 + i * 15, t, { anchor });
      top = Math.max(top, 22 + i * 15);
    });
  rows.forEach((row, i) => {
    const names = draw.wrap(row.label, nameWidth, NAME);
    const said = draw.wrap(words[i] ?? "", width, WORDS);
    const height = wide
      ? Math.max(38, names.length * 18 + 14)
      : names.length * 18 + 36 + said.length * 18;
    const middle = wide ? top + height / 2 : top + names.length * 18 + 20;
    const nameTop = wide ? middle - names.length * 9 : top + 6;
    if (i > 0) draw.line([0, top], [width, top], p.line, 1);
    names.forEach((t, j) => draw.text(0, nameTop + 14 + j * 18, t, { ...NAME, fill: p.text }));
    const [a, b] = wide ? [top, top + height] : [middle - 11, middle + 11];
    draw.line([x(0), a], [x(0), b], p.muted, 1);
    const { difference: d, distinguishable } = row.comparison;
    const clear = distinguishable === true;
    if (d) {
      const good = d.by > 0 === (row.better === "up");
      const ink = clear && row.better !== undefined ? p.tone[good ? "success" : "danger"] : p.text;
      draw.line([x(d.low), middle], [x(d.high), middle], p.muted, 3, { strokeLinecap: "round" });
      const at = round(x(d.by));
      draw.nodes.push(
        clear
          ? {
              tag: "path",
              attributes: {
                d:
                  d.by > 0
                    ? `M${at + 7} ${round(middle)}l-12 7v-14z`
                    : `M${at - 7} ${round(middle)}l12 7v-14z`,
                fill: ink,
                stroke: p.ground,
                strokeWidth: 2,
                strokeLinejoin: "round",
              },
            }
          : {
              tag: "circle",
              attributes: { cx: at, cy: middle, r: 5, fill: p.ground, stroke: ink, strokeWidth: 2 },
            },
      );
    }
    const style: TextStyle = clear ? { ...WORDS, weight: 500, fill: p.text } : WORDS;
    if (wide) draw.text(x1 + 28, middle + 5, words[i] ?? "", style);
    else said.forEach((t, j) => draw.text(0, middle + 24 + j * 18, t, style));
    draw.hit(`row-${i}`, [0, top, width, height], `${row.label}: ${words[i]}`);
    top += height;
  });
  return { width, height: Math.ceil(top + 4), label: o.label, nodes: draw.nodes, hits: draw.hits };
}
