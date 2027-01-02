// Rates of up to three groups on one scale, one row per measure, with the counts beside them.
import { type Rate, rateInterval, share } from "@keel-kit/metrics";
import { invariant } from "@keel-kit/result/invariant";
import type { FigureDrawing } from "./drawing.ts";
import { canvas, type FigureFrame, inkOf, legend, marker, type TextStyle } from "./frame.ts";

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
  const { narrow, widthOf } = draw;
  const counts = rows.map((r) =>
    groups.map((_, g) => {
      const rate = r.rates[g];
      return rate === undefined || rate.n === 0 ? labels.empty : labels.count(rate);
    }),
  );
  // Counts stand in columns, one per group. In the narrow layout they stand under the scale.
  const columns = groups.map(
    (name, g) =>
      18 +
      Math.max(
        widthOf(name, { ...COUNT, weight: 600 }),
        ...counts.map((c) => widthOf(c[g] ?? "", COUNT)),
      ),
  );
  const columnsWidth = columns.reduce((sum, w) => sum + w + 16, 0);
  const wide = !narrow && columnsWidth <= width * 0.5;
  const nameWidth = wide
    ? Math.min(
        width * 0.3,
        Math.max(0, ...rows.flatMap((r) => [widthOf(r.label, NAME), widthOf(r.note ?? "")])),
      )
    : width;
  const x0 = wide ? nameWidth + 28 : 8;
  const x1 = wide ? width - columnsWidth - 12 : width - 8;
  const x = (v: number): number => x0 + v * (x1 - x0);
  const columnStart = (g: number): number =>
    width - columns.slice(g).reduce((sum, w) => sum + w + 16, 0) + 16;

  const stops = x1 - x0 < 260 ? [0, 0.5, 1] : STOPS;
  const grid = (from: number, to: number): void => {
    for (const s of stops) draw.line([x(s), from], [x(s), to], p.line, 1);
  };
  for (const s of stops)
    draw.text(x(s), 12, labels.percent(s), {
      anchor: wide || (s > 0 && s < 1) ? "middle" : s === 0 ? "start" : "end",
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
    const clusters: (typeof shown)[] = [];
    for (const s of shown) {
      const before = clusters.at(-1)?.at(-1);
      if (before && x(s.at) - x(before.at) < 11) clusters.at(-1)?.push(s);
      else clusters.push([s]);
    }
    for (const cluster of clusters)
      cluster.forEach((s, j) =>
        marker(draw, p, s.g, x(s.at), middle + (j - (cluster.length - 1) / 2) * 12),
      );

    const words = groups.map((name, g) => `${name} ${counts[i]?.[g] ?? ""}`);
    if (wide)
      groups.forEach((_, g) =>
        draw.text(columnStart(g) + 18, middle + 5, counts[i]?.[g] ?? "", {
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
