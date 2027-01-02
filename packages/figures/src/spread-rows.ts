// How values such as waits are spread: a small distribution per group with its median and its middle half.
import { percentile, type Spread, spread } from "@keel-kit/metrics";
import { invariant } from "@keel-kit/result/invariant";
import type { FigureDrawing } from "./drawing.ts";
import {
  besideScale,
  canvas,
  type FigureFrame,
  inkOf,
  legend,
  marker,
  round,
  secondsAxis,
  type TextStyle,
} from "./frame.ts";

export interface SpreadRow {
  readonly label: string;
  /** What is counted, in words, such as "212 replies". */
  readonly note?: string;
  /** In seconds, one per case. `Infinity` for a case in which it never happened. */
  readonly seconds: readonly number[];
  /** Which group's colour and shape the row has, from 0. Default: its position. */
  readonly group?: number;
}

export interface SpreadLabels {
  /**
   * The row in words, such as "1.4 s, 9 in 10 within 3.1 s". A value is `Infinity` when it never happened in
   * that many cases, so it needs words of its own.
   */
  readonly summary: (spread: Spread) => string;
  /** A time on the axis, such as "15 s". */
  readonly seconds: (seconds: number) => string;
  /** What the axis counts, such as "time until the reply". */
  readonly axis: string;
  /** What the hill counts, such as "replies". */
  readonly cases: string;
  /** What the mark, the thick line and the thin line are. */
  readonly median: string;
  readonly middle: string;
  readonly most: string;
  /** For cases after the end of the axis, such as "4 later". */
  readonly later: (count: number) => string;
  /** For a row without cases, such as "no data". */
  readonly empty: string;
}

export interface SpreadRowsOptions extends FigureFrame {
  readonly labels: SpreadLabels;
  /** The end of the axis in seconds. Later cases still count, and their number is shown. */
  readonly upTo: number;
}

const NAME: TextStyle = { size: 14, weight: 500 };
const WORDS: TextStyle = { size: 13 };
const HILL = 34;
/** In px, about. */
const BIN = 11;

/**
 * One row per group on a shared axis. The hill shows how the cases are spread: its height is the share of the
 * group's cases, on one scale for all rows. Below it stand the median, the middle half and, as a thin line,
 * the time that 9 in 10 cases stay within. An arrow says that they run on beyond the axis.
 */
export function spreadRows(rows: readonly SpreadRow[], o: SpreadRowsOptions): FigureDrawing {
  const { paint: p, width, labels, upTo } = o;
  invariant(upTo > 0, `spreadRows: upTo must be greater than 0, but got ${upTo}`);
  const draw = canvas(o);
  const told = rows.map(({ seconds }) => {
    const s = spread(seconds);
    const late = seconds.filter((v) => v > upTo).length;
    if (!s) return labels.empty;
    return late === 0 ? labels.summary(s) : `${labels.summary(s)}, ${labels.later(late)}`;
  });
  const texts = rows.flatMap((r, i) => [r.label, r.note ?? "", told[i] ?? ""]);
  const beside = besideScale(draw, texts, NAME, {
    most: width * 0.36,
    room: width - 36,
    scale: 220,
  });
  const nameWidth = beside ?? width;
  const x0 = beside === undefined ? 8 : beside + 28;
  const x1 = width - 8;
  const x = (s: number): number => x0 + (Math.min(s, upTo) / upTo) * (x1 - x0);

  const count = Math.max(1, Math.round((x1 - x0) / BIN));
  const hills = rows.map(({ seconds }) => {
    const bins = Array.from({ length: count }, () => 0);
    for (const v of seconds) {
      if (v > upTo) continue;
      const at = Math.min(count - 1, Math.max(0, Math.floor((v / upTo) * count)));
      bins[at] = (bins[at] ?? 0) + 1 / seconds.length;
    }
    return bins;
  });
  const highest = Math.max(1e-9, ...hills.flat());

  let top = 0;
  rows.forEach((row, i) => {
    const group = row.group ?? i;
    const names = draw.wrap(row.label, nameWidth, NAME);
    const notes = row.note === undefined ? [] : draw.wrap(row.note, nameWidth);
    const said = draw.wrap(told[i] ?? "", nameWidth, WORDS);
    const textHeight = names.length * 18 + said.length * 17 + notes.length * 16;
    const base = top + (beside === undefined ? textHeight + 6 : 4) + HILL;
    names.forEach((t, j) => draw.text(0, top + 14 + j * 18, t, { ...NAME, fill: p.text }));
    said.forEach((t, j) =>
      draw.text(0, top + names.length * 18 + 13 + j * 17, t, { ...WORDS, fill: p.text }),
    );
    notes.forEach((t, j) =>
      draw.text(0, top + names.length * 18 + said.length * 17 + 12 + j * 16, t),
    );

    draw.line([x0, base], [x1, base], p.line, 1);
    const ink = inkOf(p, group);
    const step = (x1 - x0) / count;
    const hill = (hills[i] ?? [])
      .map((v, j) =>
        v === 0
          ? ""
          : `M${round(x0 + j * step)} ${round(base)}v${round((-v / highest) * HILL)}h${round(step)}V${round(base)}z`,
      )
      .join("");
    if (hill !== "")
      draw.nodes.push({ tag: "path", attributes: { d: hill, fill: ink, opacity: 0.45 } });
    const at = (share: number): number | undefined => percentile(row.seconds, share);
    const [q1, median, q3, most] = [at(0.25), at(0.5), at(0.75), at(0.9)];
    const line = base + 12;
    if (q1 !== undefined && median !== undefined && q3 !== undefined && most !== undefined) {
      if (q3 <= upTo) draw.line([x(q3), line], [x(most), line], p.muted, 1.5);
      if (most <= upTo) draw.line([x(most), line - 4], [x(most), line + 4], p.muted, 1.5);
      if (q1 <= upTo)
        draw.line(
          [x(q1), line],
          [x(q3), line],
          p.muted,
          4,
          q3 <= upTo ? { strokeLinecap: "round" } : {},
        );
      // An arrow where the lines run on beyond the axis.
      if (most > upTo)
        draw.nodes.push({
          tag: "path",
          attributes: { d: `M${round(x1)} ${round(line - 6)}l7 6-7 6z`, fill: p.muted },
        });
      if (median <= upTo) marker(draw, p, group, x(median), line);
    }
    const bottom = Math.max(line + 10, beside === undefined ? 0 : top + textHeight + 2);
    draw.hit(`row-${i}`, [0, top, width, bottom - top], `${row.label}: ${told[i]}`);
    top = bottom + 12;
  });

  draw.line([x0, top], [x1, top], p.line, 1);
  secondsAxis(draw, { x, upTo, y: top + 16, width, words: labels.seconds });
  const counts = draw.wrap(labels.axis, x1 - x0);
  counts.forEach((t, i) => draw.text(x1, top + 34 + i * 16, t, { anchor: "end" }));
  const bottom = legend(
    draw,
    [
      {
        draw: (at, y) => {
          const d = `M${round(at - 7)} ${round(y + 5)}v-4h4v-6h5v4h5v6z`;
          draw.nodes.push({ tag: "path", attributes: { d, fill: p.muted, opacity: 0.45 } });
        },
        text: labels.cases,
      },
      { draw: (at, y) => marker(draw, p, rows[0]?.group ?? 0, at, y), text: labels.median },
      {
        draw: (at, y) =>
          draw.line([at - 5, y], [at + 5, y], p.muted, 4, { strokeLinecap: "round" }),
        text: labels.middle,
      },
      {
        draw: (at, y) => {
          draw.line([at - 6, y], [at + 5, y], p.muted, 1.5);
          draw.line([at + 5, y - 4], [at + 5, y + 4], p.muted, 1.5);
        },
        text: labels.most,
      },
    ],
    0,
    top + 34 + counts.length * 16 + 8,
    width,
  );
  return {
    width,
    height: Math.ceil(bottom + 10),
    label: o.label,
    nodes: draw.nodes,
    hits: draw.hits,
  };
}
