// The share of cases over time, as a curve for up to three groups.
import { type Rate, rateInterval, share, shareWithin } from "@keel-kit/metrics";
import { invariant } from "@keel-kit/result/invariant";
import { CHART_MARKS } from "@keel-kit/tokens";
import type { FigureDrawing } from "./drawing.ts";
import { canvas, everySeconds, type FigureFrame, inkOf, legend, marker, round } from "./frame.ts";

export interface CurveGroup {
  readonly label: string;
  /** Seconds until it happened, one per case. `Infinity` for a case in which it never did. */
  readonly seconds: readonly number[];
}

export interface CurveLabels {
  /** A share between 0 and 1, such as "25 %". */
  readonly percent: (share: number) => string;
  /** A time on the axis, such as "15 s". */
  readonly seconds: (seconds: number) => string;
  /** What the axis counts, such as "time since the goodbye". */
  readonly axis: string;
  /** The words at the limit, such as "goal: 2 s". */
  readonly limit?: string;
  /** For a group without cases, such as "no data". */
  readonly empty: string;
  /** What the pale band is, such as "95 % range". Needed with `interval`. */
  readonly interval?: string;
}

export interface CurveOptions extends FigureFrame {
  readonly labels: CurveLabels;
  /** `within`: the share in which it has happened by then. `open`: the share in which it has not yet. */
  readonly shows: "within" | "open";
  /** The end of the axis in seconds. Later cases still count. */
  readonly upTo: number;
  /** A time worth comparing at. Each group's share there is part of its label. Default: the end. */
  readonly limit?: number;
  /** Draws the 95 % interval as a pale band. Nothing else moves. */
  readonly interval?: boolean;
}

const HEIGHT = 200;
/** Steps closer than this, in px, are drawn as one. It keeps a curve of many thousand cases small. */
const APART = 0.5;

const path = (points: readonly { from: number; to: number; y: number }[]): string =>
  points.map((q, j) => `${j === 0 ? "M" : "L"}${q.from} ${q.y}H${q.to}`).join("");

/**
 * Steps, not smoothed: the curve changes where a case happened. The legend gives each group's share at the
 * limit, with the time it is read at.
 */
export function shareCurve(groups: readonly CurveGroup[], o: CurveOptions): FigureDrawing {
  const { paint: p, width, labels } = o;
  invariant(
    groups.length >= 1 && groups.length <= 3,
    `shareCurve: one to three groups share an axis, but got ${groups.length}`,
  );
  invariant(o.upTo > 0, `shareCurve: upTo must be greater than 0, but got ${o.upTo}`);
  invariant(
    o.interval !== true || labels.interval !== undefined,
    "shareCurve: the ranges need a name; pass labels.interval",
  );
  const draw = canvas(o);
  const limit = o.limit ?? o.upTo;
  const x0 = Math.max(...[0, 0.5, 1].map((v) => draw.widthOf(labels.percent(v)))) + 10;
  const x1 = width - 8;
  const goal = labels.limit === undefined ? [] : draw.wrap(labels.limit, width);
  const top = 10 + goal.length * 14;
  const x = (s: number): number => x0 + (s / o.upTo) * (x1 - x0);
  const y = (v: number): number => top + (1 - v) * HEIGHT;
  for (const v of [0, 0.5, 1]) {
    draw.line([x0, y(v)], [x1, y(v)], p.line, 1);
    draw.text(x0 - 8, y(v) + 4, labels.percent(v), { anchor: "end" });
  }
  // Words near an edge move inwards, so the steps leave room for that.
  const inside = (at: number, words: string): number => {
    const half = draw.widthOf(words) / 2;
    return Math.min(width - half, Math.max(half, at));
  };
  const widest = Math.max(...[0, o.upTo].map((s) => draw.widthOf(labels.seconds(s))));
  const every = everySeconds(
    o.upTo,
    x1 - x0,
    Math.max(44, widest + Math.max(0, widest / 2 - 8) + 12),
  );
  for (let s = 0; s <= o.upTo + 1e-9; s += every) {
    const words = labels.seconds(s);
    draw.text(inside(x(s), words), y(0) + 18, words, { anchor: "middle" });
  }
  const names = draw.wrap(labels.axis, x1 - x0);
  names.forEach((t, i) => draw.text(x1, y(0) + 36 + i * 16, t, { anchor: "end" }));

  const shown = ({ k, n }: Rate): Rate => (o.shows === "within" ? { k, n } : { k: n - k, n });
  const drawn = groups.map((g, i) => {
    const n = g.seconds.length;
    if (n === 0) return undefined;
    const sorted = g.seconds.toSorted((a, b) => a - b);
    const steps = [{ from: round(x0), rate: shown(shareWithin(sorted, 0)) }];
    sorted.forEach((t, j) => {
      if (t <= 0 || t >= o.upTo || sorted[j + 1] === t) return;
      const step = { from: round(x(t)), rate: shown({ k: j + 1, n }) };
      const last = steps.at(-1);
      if (last && step.from - last.from < APART)
        steps[steps.length - 1] = { ...step, from: last.from };
      else steps.push(step);
    });
    const points = steps.map(({ from, rate }, j) => ({
      from,
      to: steps[j + 1]?.from ?? round(x1),
      v: rate.k / rate.n,
      ...(rateInterval(rate) ?? { low: 0, high: 1 }),
    }));
    return { i, points };
  });
  if (o.interval === true)
    for (const d of drawn) {
      if (!d) continue;
      const upper = path(d.points.map((q) => ({ ...q, y: round(y(q.high)) })));
      const lower = d.points
        .toReversed()
        .map((q) => `L${q.to} ${round(y(q.low))}H${q.from}`)
        .join("");
      draw.nodes.push({
        tag: "path",
        attributes: { d: `${upper}${lower}z`, fill: inkOf(p, d.i), opacity: 0.14 },
      });
    }
  for (const d of drawn) {
    if (!d) continue;
    const dash = CHART_MARKS[d.i]?.dash.join(" ") ?? "";
    draw.nodes.push({
      tag: "path",
      attributes: {
        d: path(d.points.map((q) => ({ ...q, y: round(y(q.v)) }))),
        fill: "none",
        stroke: inkOf(p, d.i),
        strokeWidth: 2,
        strokeLinejoin: "round",
        ...(dash === "" ? {} : { strokeDasharray: dash }),
      },
    });
  }
  if (o.limit !== undefined) {
    draw.line([x(limit), top - 8], [x(limit), y(0)], p.text, 1, { strokeDasharray: "2 3" });
    goal.forEach((t, i) =>
      draw.text(inside(x(limit), t), 11 + i * 14, t, { anchor: "middle", fill: p.text }),
    );
  }
  // Marks where the shares in the legend are read.
  const shares = groups.map((g) => share(shown(shareWithin(g.seconds, limit))));
  shares.forEach((v, i) => {
    if (v !== undefined) marker(draw, p, i, x(limit), y(v));
  });
  const items = groups.map((g, i) => {
    const v = shares[i];
    const text =
      v === undefined
        ? `${g.label}: ${labels.empty}`
        : `${g.label}: ${labels.percent(v)} (${labels.seconds(limit)})`;
    draw.hit(`group-${i}`, [x0, top, x1 - x0, HEIGHT], text);
    return { draw: (mx: number, my: number) => marker(draw, p, i, mx, my), text };
  });
  const band = (mx: number, my: number): void => {
    draw.nodes.push({
      tag: "rect",
      attributes: { x: mx - 7, y: my - 5, width: 14, height: 10, fill: p.muted, opacity: 0.3 },
    });
  };
  const bottom = legend(
    draw,
    [
      ...items,
      // Its place stays free while the ranges are off, so that a page can switch without a jump.
      ...(labels.interval === undefined
        ? []
        : [{ draw: band, text: labels.interval, shown: o.interval === true }]),
    ],
    0,
    y(0) + 36 + names.length * 16 + 8,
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
