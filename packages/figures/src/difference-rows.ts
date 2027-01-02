// Differences of rates with their intervals around a zero line, one row per comparison.
import type { Comparison, Interval } from "@keel-kit/metrics";
import { invariant } from "@keel-kit/result/invariant";
import type { FigureDrawing } from "./drawing.ts";
import { besideScale, canvas, type FigureFrame, inside, round, type TextStyle } from "./frame.ts";

export interface DifferenceRow {
  readonly label: string;
  /** From `compareRates` or `rateTable`, where comparisons that are read together are corrected together. */
  readonly comparison: Comparison;
  /** Which direction is good news. Without it a change is shown without judgement. */
  readonly better?: "up" | "down";
}

export interface DifferenceLabels {
  /**
   * A difference of shares with its sign, such as "+4 points". A row passes its comparison along, so that
   * rounded shares and their difference can be made to agree. The numbers of the scale come without one.
   */
  readonly points: (difference: number, comparison?: Comparison) => string;
  /** When a change cannot be told from chance, such as "no clear change". */
  readonly unclear: string;
  /** When one of the bases is empty, such as "no data". */
  readonly empty: string;
}

export interface DifferenceRowsOptions extends FigureFrame {
  readonly labels: DifferenceLabels;
  /**
   * The ends of the scale as shares, such as `{ low: -0.2, high: 0.6 }`. It always holds zero and grows when
   * an interval lies beyond it. Default: as far to both sides as the widest interval needs.
   */
  readonly scale?: Interval;
}

const NAME: TextStyle = { size: 14, weight: 500 };
const WORDS: TextStyle = { size: 13 };
const SCALE = 190;

/** Up to the next ten points. */
const tens = (v: number): number => Math.min(1, Math.ceil(v * 10 - 1e-9) / 10);

/** A filled mark is a clear change, a ring one that chance can explain. The words beside it say so too. */
export function differenceRows(
  rows: readonly DifferenceRow[],
  o: DifferenceRowsOptions,
): FigureDrawing {
  const { paint: p, width, labels } = o;
  const draw = canvas(o);
  const { widthOf } = draw;
  const words = rows.map(({ comparison: c }) => {
    if (!c.difference) return labels.empty;
    const by = labels.points(c.difference.by, c);
    return c.distinguishable ? by : `${by}, ${labels.unclear}`;
  });
  const wordsWidth = Math.max(0, ...words.map((w) => widthOf(w, { ...WORDS, weight: 500 })));
  // Beside each other only when the scale keeps enough room for short intervals.
  const beside = besideScale(
    draw,
    rows.map((r) => r.label),
    NAME,
    { most: width * 0.3, room: width - wordsWidth - 56, scale: SCALE },
  );
  const wide = beside !== undefined;
  const nameWidth = beside ?? width;
  // The scale reaches the widest interval, in steps of ten points.
  const found = rows.flatMap(({ comparison: { difference: d } }) => (d ? [d] : []));
  const down = tens(Math.max(0, ...found.map((d) => -d.low)));
  const up = tens(Math.max(0, ...found.map((d) => d.high)));
  const both = Math.max(0.1, down, up);
  const low = o.scale ? Math.min(0, o.scale.low, -down) : -both;
  const high = o.scale ? Math.max(0, o.scale.high, up) : both;
  invariant(
    high > low && low >= -1 && high <= 1,
    `differenceRows: the scale lies between -1 and 1, but got ${low} to ${high}`,
  );
  const x0 = wide ? nameWidth + 28 : 8;
  const x1 = wide ? width - wordsWidth - 28 : width - 8;
  const x = (v: number): number => x0 + ((v - low) / (high - low)) * (x1 - x0);

  // Long units wrap. A number that would touch another stands below it.
  const space = (wide ? (x1 - x0) / 2 : width / 3) - 8;
  const placed: { from: number; to: number; bottom: number }[] = [];
  let top = 22;
  for (const v of new Set([0, low, high])) {
    const end = labels.points(v);
    const word = Math.max(...end.split(/\s+/).map((w) => widthOf(w)));
    const lines = draw.wrap(end, Math.min(width / 2, Math.max(space, word)));
    const longest = lines.toSorted((a, b) => widthOf(b) - widthOf(a))[0] ?? "";
    const middle = inside(draw, width, x(v), longest);
    const half = widthOf(longest) / 2;
    const [from, to] = [middle - half - 4, middle + half + 4];
    const above = placed.filter((b) => b.from < to && from < b.to).map((b) => b.bottom);
    const first = Math.max(0, ...above);
    lines.forEach((t, i) => draw.text(middle, first + 12 + i * 15, t, { anchor: "middle" }));
    const bottom = first + lines.length * 15;
    placed.push({ from, to, bottom });
    top = Math.max(top, bottom + 7);
  }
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
