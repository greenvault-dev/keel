// Rates of up to three groups on one scale, one row per measure, with the counts beside them.
import { type Rate, rateInterval, share } from "@keel-kit/metrics";
import { invariant } from "@keel-kit/result/invariant";
import type { FigureDrawing } from "./drawing.ts";
import {
  besideScale,
  canvas,
  clusters,
  type FigureFrame,
  inkOf,
  legend,
  MARK_STEP,
  marker,
  scaleEnd,
  type TextStyle,
} from "./frame.ts";

export interface RateGroupsRow {
  readonly label: string;
  /** What is counted, in words, such as "searches". */
  readonly note?: string;
  /** One rate per group, in the order of `groups`. Undefined when the group was not measured. */
  readonly rates: readonly (Rate | undefined)[];
}

export interface RateGroupsLabels {
  /** A count, such as "11 of 12". */
  readonly count: (rate: Rate) => string;
  /** A share between 0 and 1, such as "25 %". */
  readonly percent: (share: number) => string;
  /** For a group without data, such as "no data". */
  readonly empty: string;
  /** What the thin lines are, such as "95 % range". Needed with `interval`. */
  readonly interval?: string;
}

export interface RateGroupsOptions extends FigureFrame {
  /** Names of the one to three groups, such as versions. */
  readonly groups: readonly string[];
  readonly labels: RateGroupsLabels;
  /** Draws the 95 % interval of each rate. Nothing else moves, so a page can switch between both drawings. */
  readonly interval?: boolean;
  /** The end of the scale as a share. Default 1. It grows when a value or its interval lies beyond it. */
  readonly upTo?: number;
}

const NAME: TextStyle = { size: 14, weight: 500 };
const COUNT: TextStyle = { size: 13 };
const STOPS = [0, 0.25, 0.5, 0.75, 1];

/** One row per measure. Marks that would cover each other move apart, up and down. */
export function rateGroups(rows: readonly RateGroupsRow[], o: RateGroupsOptions): FigureDrawing {
  const { paint: p, width, labels, groups } = o;
  invariant(
    groups.length >= 1 && groups.length <= 3,
    `rateGroups: one to three groups share a scale, but got ${groups.length}; use a row for each group`,
  );
  invariant(
    o.interval !== true || labels.interval !== undefined,
    "rateGroups: the ranges need a name; pass labels.interval",
  );
  const draw = canvas(o);
  const { widthOf } = draw;
  const counts = rows.map((r) =>
    groups.map((_, g) => {
      const rate = r.rates[g];
      return rate === undefined || rate.n === 0 ? labels.empty : labels.count(rate);
    }),
  );
  // Counts stand in columns, one per group. In the narrow layout they stand under the scale.
  const columns = groups.map((name, g) =>
    Math.max(
      18 + widthOf(name, { ...COUNT, weight: 600 }),
      ...counts.map((c) => widthOf(c[g] ?? "", COUNT)),
    ),
  );
  const columnsWidth = columns.reduce((sum, w) => sum + w + 16, 0);
  const beside = besideScale(
    draw,
    rows.flatMap((r) => [r.label, r.note ?? ""]),
    NAME,
    { most: width * 0.3, room: width - columnsWidth - 40, scale: 160 },
  );
  const wide = beside !== undefined;
  const nameWidth = beside ?? width;
  const x0 = wide ? nameWidth + 28 : 8;
  const x1 = wide ? width - columnsWidth - 12 : width - 8;
  // The intervals count also while they are not drawn, so that switching them on moves nothing.
  const highs = rows.flatMap((r) => r.rates.map((rate) => (rate && rateInterval(rate)?.high) ?? 0));
  const most = Math.max(0, ...highs);
  const end = o.upTo === undefined ? 1 : o.upTo >= most ? o.upTo : scaleEnd(most);
  const x = (v: number): number => x0 + (v / end) * (x1 - x0);
  const columnStart = (g: number): number =>
    width - columns.slice(g).reduce((sum, w) => sum + w + 16, 0) + 16;

  // Quarters only where they are whole numbers of percent.
  const quarters = x1 - x0 >= 260 && Math.abs(end * 25 - Math.round(end * 25)) < 1e-9;
  const stops = (quarters ? STOPS : [0, 0.5, 1]).map((s) => s * end);
  const grid = (from: number, to: number): void => {
    for (const s of stops) draw.line([x(s), from], [x(s), to], p.line, 1);
  };
  for (const s of stops)
    draw.text(x(s), 12, labels.percent(s), {
      anchor: wide || (s > 0 && s < end) ? "middle" : s === 0 ? "start" : "end",
    });
  if (wide)
    groups.forEach((name, g) => {
      marker(draw, p, g, columnStart(g) + 6, 8);
      draw.text(columnStart(g) + 18, 12, name, { ...COUNT, weight: 600, fill: p.text });
    });

  let top = 24;
  rows.forEach((row, i) => {
    const names = draw.wrap(row.label, nameWidth, NAME);
    const notes = row.note === undefined ? [] : draw.wrap(row.note, nameWidth);
    const textHeight = names.length * 18 + notes.length * 16;
    const height = wide ? Math.max(56, textHeight + 20) : textHeight + 62;
    const middle = wide ? top + height / 2 - 4 : top + textHeight + 26;
    const textTop = wide ? top + (height - textHeight) / 2 : top + 6;
    if (i > 0) draw.line([0, top], [width, top], p.line, 1);
    grid(wide ? top : top + textHeight + 12, wide ? top + height : top + height - 2);
    names.forEach((t, j) => draw.text(0, textTop + 13 + j * 18, t, { ...NAME, fill: p.text }));
    notes.forEach((t, j) => draw.text(0, textTop + names.length * 18 + 11 + j * 16, t));

    const shown = groups
      .flatMap((_, g) => {
        const rate = row.rates[g];
        const at = rate && share(rate);
        return rate === undefined || at === undefined ? [] : [{ g, rate, at }];
      })
      .toSorted((a, b) => a.at - b.at || a.g - b.g);
    const [first, last] = [shown[0], shown.at(-1)];
    if (first && last && last.at > first.at)
      draw.line([x(first.at), middle], [x(last.at), middle], p.line, 2);
    if (o.interval === true)
      for (const { g, rate } of shown) {
        const range = rateInterval(rate);
        const y = middle + 20 + g * 4;
        if (range)
          draw.line([x(range.low), y], [x(range.high), y], inkOf(p, g), 2, {
            strokeLinecap: "round",
          });
      }
    // Marks closer than their size form a cluster that is spread around the line.
    for (const cluster of clusters(shown, (s) => x(s.at)))
      cluster.forEach((s, j) =>
        marker(draw, p, s.g, x(s.at), middle + (j - (cluster.length - 1) / 2) * MARK_STEP),
      );

    const words = groups.map((name, g) => `${name}: ${counts[i]?.[g] ?? ""}`);
    if (wide)
      groups.forEach((_, g) =>
        draw.text(columnStart(g), middle + 5, counts[i]?.[g] ?? "", {
          ...COUNT,
          fill: p.text,
        }),
      );
    let bottom = top + height;
    if (!wide)
      bottom =
        legend(
          draw,
          words.map((text, g) => ({ draw: (at, y) => marker(draw, p, g, at, y), text })),
          0,
          bottom + 14,
          width,
        ) + 12;
    draw.hit(`row-${i}`, [0, top, width, bottom - top], `${row.label}: ${words.join(", ")}`);
    top = bottom;
  });
  // Its place stays free while the ranges are off, so that a page can switch without a jump.
  if (labels.interval !== undefined) {
    const range = (at: number, y: number): void =>
      groups.forEach((_, g) => {
        const line = y + (g - (groups.length - 1) / 2) * 4;
        draw.line([at - 6, line], [at + 6, line], inkOf(p, g), 2, { strokeLinecap: "round" });
      });
    const item = { draw: range, text: labels.interval, shown: o.interval === true };
    top = legend(draw, [item], 0, top + 18, width) + 6;
  }
  return { width, height: Math.ceil(top + 2), label: o.label, nodes: draw.nodes, hits: draw.hits };
}
