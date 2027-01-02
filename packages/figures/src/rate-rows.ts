// The rate row: a value with its base, its interval and its change, one row per rate on a shared scale.
import { type Comparison, compareRates, type Rate, rateInterval, share } from "@keel-kit/metrics";
import { invariant } from "@keel-kit/result/invariant";
import type { FigureDrawing } from "./drawing.ts";
import { canvas, type FigureFrame, legend, marker, round, type TextStyle } from "./frame.ts";

export interface RateRow {
  readonly label: string;
  readonly now: Rate;
  /** What `now` is compared with: an earlier period, another version, another group. */
  readonly before?: Rate;
  /**
   * From `compareRates` or `rateTable`, when more is read together than the rows of this figure. Give the
   * same one to every figure of a page, so that they agree. It must be that of `now` and `before`. Without
   * it the rows are compared here.
   */
  readonly comparison?: Comparison;
  /** Which direction is good news. Without it a change is shown without judgement. */
  readonly better?: "up" | "down";
}

/** All words and numbers of the figure, in the reader's language. */
export interface RateRowLabels {
  /** The base in words, such as "40 of 250 conversations". */
  readonly base: (rate: Rate) => string;
  /** A share between 0 and 1, such as "16 %". */
  readonly percent: (share: number) => string;
  /**
   * A difference of shares with its sign, such as "+4 points". The comparison comes with it, so
   * that rounded shares and their difference can be made to agree.
   */
  readonly points: (difference: number, comparison?: Comparison) => string;
  /** When a change cannot be told from chance, such as "no clear change". */
  readonly unclear: string;
  /** When the base is empty, such as "no data". */
  readonly empty: string;
  /** What the dot, the tick and the thick line are, for the line under the rows. */
  readonly now: string;
  readonly before: string;
  readonly interval: string;
}

export interface RateRowsOptions extends FigureFrame {
  readonly labels: RateRowLabels;
  /** Which group's colour and shape the dots have, from 0. Default 0. */
  readonly group?: number;
  /** Whether the 95 % interval is drawn. Default true. */
  readonly interval?: boolean;
  /** The end of the scale as a share. Default 1. It grows when a drawn value lies beyond it. */
  readonly upTo?: number;
}

const NAME: TextStyle = { size: 14, weight: 500 };
const VALUE: TextStyle = { size: 20, weight: 600 };
const EMPTY: TextStyle = { size: 14 };
const CHANGE: TextStyle = { size: 13 };
const LINE = 18;

const same = (a: Rate, b: Rate | undefined): boolean => a.k === b?.k && a.n === b.n;

/**
 * One row per rate. Comparisons of all rows are corrected together, so a change is called clear only when it
 * still is among all those shown. Several groups are several rows.
 */
export function rateRows(rows: readonly RateRow[], o: RateRowsOptions): FigureDrawing {
  const { paint, width, labels } = o;
  const draw = canvas(o);
  const { narrow, widthOf } = draw;
  const withInterval = o.interval ?? true;

  for (const { label, now, before, comparison: c } of rows) {
    invariant(
      c === undefined || (same(c.now, now) && same(c.before, before)),
      `rateRows: the comparison of "${label}" is not that of its now and before`,
    );
  }
  const compared = rows.filter((r) => r.before !== undefined && r.comparison === undefined);
  const comparisons = compareRates(
    compared.map(({ now, before }) => ({ now, before: before ?? now })),
  );
  const change = (row: RateRow): Comparison | undefined =>
    row.comparison ?? comparisons[compared.indexOf(row)];
  const changeText = (row: RateRow): string | undefined => {
    const c = change(row);
    if (c?.difference)
      return c.distinguishable ? labels.points(c.difference.by, c) : labels.unclear;
    return row.before?.n === 0 ? `${labels.before}: ${labels.empty}` : undefined;
  };

  const widest = (texts: readonly string[], style: TextStyle): number =>
    Math.max(0, ...texts.map((t) => widthOf(t, style)));
  const bases = rows.map((r) => labels.base(r.now));
  const values = rows.map((r) => {
    const v = share(r.now);
    return v === undefined ? labels.empty : labels.percent(v);
  });
  const nameWidth = narrow
    ? width
    : Math.min(
        width * 0.34,
        Math.max(
          widest(
            rows.map((r) => r.label),
            NAME,
          ),
          widest(bases, {}),
        ),
      );
  const styles = rows.map((r) => (r.now.n === 0 ? EMPTY : VALUE));
  const valueWidth = Math.min(
    width * 0.3,
    Math.max(0, ...values.map((v, i) => widthOf(v, styles[i]))),
  );
  const changes = rows.map(changeText);
  const said = changes.flatMap((c) => c ?? []);
  const valueX = narrow ? 0 : nameWidth + 20;
  const x0 = valueX + valueWidth + 16;
  // On one line as long as the scale keeps its room.
  const room = Math.max(width * 0.25, width - x0 - 20 - 220);
  const changeWidth = narrow || said.length === 0 ? 0 : Math.min(room, widest(said, CHANGE) + 16);
  const x1 = width - (changeWidth === 0 ? 8 : changeWidth + 20);

  const drawn = rows.flatMap((r) => [
    share(r.now) ?? 0,
    (r.before && share(r.before)) ?? 0,
    (withInterval && rateInterval(r.now)?.high) || 0,
  ]);
  const end = Math.max(o.upTo ?? 1, ...drawn);
  const x = (v: number): number => x0 + (v / end) * (x1 - x0);

  const tick = (at: number, y: number): void => draw.line([at, y - 9], [at, y + 9], paint.muted, 2);
  const range = (a: number, b: number, y: number): void =>
    draw.line([a, y], [b, y], paint.muted, 3, { strokeLinecap: "round" });
  const dot = (at: number, y: number): void => marker(draw, paint, o.group ?? 0, at, y);
  const arrow = (row: RateRow, lines: readonly string[], cx: number, y: number): void => {
    const c = change(row);
    const clear = c?.distinguishable === true;
    const style: TextStyle = clear ? { ...CHANGE, weight: 500, fill: paint.text } : CHANGE;
    lines.forEach((t, i) => draw.text(cx + 16, y + i * 16, t, style));
    const by = c?.difference?.by;
    if (by === undefined) return;
    if (!clear) {
      draw.line([cx, y - 4], [cx + 10, y - 4], paint.muted, 2);
      return;
    }
    const good = by > 0 === (row.better === "up");
    const tone = row.better === undefined ? paint.text : paint.tone[good ? "success" : "danger"];
    const d =
      by > 0 ? `M${round(cx)} ${round(y)}l5-9 5 9z` : `M${round(cx)} ${round(y - 9)}l5 9 5-9z`;
    draw.nodes.push({ tag: "path", attributes: { d, fill: tone } });
  };

  // Beside the base when that fits in every row, otherwise on lines of its own in all of them.
  const besideBase = rows.every((_, i) => {
    const last = draw.wrap(bases[i] ?? "", width).at(-1) ?? "";
    return widthOf(last) + 32 + widthOf(changes[i] ?? "", CHANGE) <= width;
  });
  let top = 0;
  rows.forEach((row, i) => {
    const names = draw.wrap(row.label, nameWidth, NAME);
    const base = draw.wrap(bases[i] ?? "", narrow ? width : nameWidth);
    const words = changes[i];
    const lines =
      words === undefined ? [] : draw.wrap(words, (narrow ? width : changeWidth) - 16, CHANGE);
    const textHeight = Math.max(names.length * LINE + base.length * 16, lines.length * 16);
    // Narrow: the name, then the scale, then base and change. Wide: all beside each other.
    const middle = narrow ? top + names.length * LINE + 22 : top + Math.max(20, textHeight / 2 + 4);
    names.forEach((t, j) => draw.text(0, top + 14 + j * LINE, t, { ...NAME, fill: paint.text }));
    const v = share(row.now);
    const interval = rateInterval(row.now);
    const style = styles[i] ?? VALUE;
    const value = draw.wrap(values[i] ?? "", valueWidth, style);
    value.forEach((t, j) => {
      const line = middle + 7 + (j - (value.length - 1) / 2) * 17;
      draw.text(valueX, line, t, v === undefined ? style : { ...style, fill: paint.text });
    });
    const baseTop = narrow ? middle + 28 + (value.length - 1) * 9 : top + names.length * LINE + 12;
    base.forEach((t, j) => draw.text(0, baseTop + j * 16, t));
    draw.line([x(0), middle], [x(end), middle], paint.line, 1);
    const before = row.before && share(row.before);
    if (before !== undefined) tick(x(before), middle);
    if (v !== undefined && interval) {
      if (withInterval) range(x(interval.low), x(interval.high), middle);
      dot(x(v), middle);
    }
    let bottom = narrow ? baseTop + (base.length - 1) * 16 : top + Math.max(textHeight, 36);
    if (words !== undefined) {
      if (narrow) {
        if (!besideBase) bottom += 20;
        arrow(row, lines, besideBase ? width - widthOf(words, CHANGE) - 16 : 0, bottom);
        bottom += (lines.length - 1) * 16;
      } else arrow(row, lines, x1 + 20, middle + 5 - (lines.length - 1) * 8);
    }
    const height = bottom + 6 - top;
    draw.hit(
      `row-${i}`,
      [0, top, width, height],
      [`${row.label}: ${values[i]}`, bases[i], words].filter(Boolean).join(", "),
    );
    top = bottom + (narrow ? 26 : 20);
  });

  // The ends of the scale, then what the marks mean.
  const scaleY = top + 2;
  draw.text(x(0), scaleY, labels.percent(0));
  draw.text(x(end), scaleY, labels.percent(end), { anchor: "end" });
  const y = legend(
    draw,
    [
      { draw: dot, text: labels.now },
      ...(rows.some((r) => r.before !== undefined) ? [{ draw: tick, text: labels.before }] : []),
      ...(withInterval
        ? [
            {
              draw: (at: number, line: number) => range(at - 5, at + 5, line),
              text: labels.interval,
            },
          ]
        : []),
    ],
    narrow ? 0 : x0,
    scaleY + 26,
    width,
  );
  return { width, height: Math.ceil(y + 10), label: o.label, nodes: draw.nodes, hits: draw.hits };
}
