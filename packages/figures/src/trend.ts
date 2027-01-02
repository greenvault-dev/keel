// The trend: one rate over periods, each judged by the range that the periods before it let expect.
import { expectedCount, type Rate, share } from "@keel-kit/metrics";
import type { FigureDrawing } from "./drawing.ts";
import {
  canvas,
  type FigureFrame,
  inkOf,
  inside,
  legend,
  marker,
  round,
  scaleEnd,
} from "./frame.ts";

export interface TrendPeriod {
  /** Such as "12 May" or "week 19". */
  readonly label: string;
  readonly rate: Rate;
  /**
   * What is known to have changed just before this period, such as "new version". It is marked with a line,
   * and the usual range begins anew from here.
   */
  readonly change?: string;
}

export interface TrendLabels {
  /** The base in words, such as "40 of 250 conversations". */
  readonly base: (rate: Rate) => string;
  /** A share between 0 and 1, such as "16 %". */
  readonly percent: (share: number) => string;
  /** What the dots are, such as "share of the week". */
  readonly value: string;
  /** What the band is, such as "usual range". */
  readonly expected: string;
  /** What a ringed dot is, such as "unusual". */
  readonly unusual: string;
  /** For a period without cases, such as "no data". */
  readonly empty: string;
}

export interface TrendOptions extends FigureFrame {
  readonly labels: TrendLabels;
  /** Periods before the first one shown. They are not drawn, but the range rests on them too. */
  readonly history?: readonly Rate[];
  /** Which group's colour and shape the dots have, from 0. Default 0. */
  readonly group?: number;
  /** The end of the scale as a share. Default: what the values and the band need. */
  readonly upTo?: number;
}

const HEIGHT = 180;
/** Below this width per period, in px, only the line and what stands out are drawn. */
const DENSE = 13;

/** The words of a known change, and where they stand. */
interface Note {
  readonly at: number;
  readonly from: number;
  readonly to: number;
  readonly line: number;
  readonly words: readonly string[];
}

/**
 * One dot per period. The band behind it is what `expectedCount` derives from all periods before it, so it
 * begins once there are enough of them, and a dot outside it is ringed. An unusual period counts as an
 * earlier one from then on and widens the band, until a `change` begins a new one. Pass comparable periods only.
 */
export function rateTrend(periods: readonly TrendPeriod[], o: TrendOptions): FigureDrawing {
  const { paint: p, width, labels } = o;
  const draw = canvas(o);
  let earlier = [...(o.history ?? [])];
  const judged = periods.map(({ label, rate, change }) => {
    if (change !== undefined) earlier = [];
    const value = share(rate);
    // A period without cases has nothing to expect.
    const range = value === undefined ? undefined : expectedCount(earlier, rate.n);
    earlier.push(rate);
    const expected = range?.ok
      ? { low: range.value.low / rate.n, high: range.value.high / rate.n }
      : undefined;
    const unusual =
      value !== undefined &&
      expected !== undefined &&
      (value < expected.low || value > expected.high);
    return { label, rate, value, expected, unusual, change };
  });
  const most = Math.max(0, ...judged.flatMap((d) => [d.value ?? 0, d.expected?.high ?? 0]));
  const end = Math.max(o.upTo ?? 0, scaleEnd(most));

  const x0 = Math.max(...[0, 0.5, 1].map((v) => draw.widthOf(labels.percent(v * end)))) + 10;
  const column = (width - 8 - x0) / Math.max(1, periods.length);
  const x = (i: number): number => x0 + (i + 0.5) * column;
  // The words of known changes stand above the scale, each below an earlier one that it would touch.
  const notes: Note[] = [];
  judged.forEach(({ change }, i) => {
    if (change === undefined) return;
    const at = x0 + i * column;
    const words = draw.wrap(change, width * 0.45);
    const wide = Math.max(...words.map((t) => draw.widthOf(t)));
    const from = at + 5 + wide <= width ? at + 5 : at - 5 - wide;
    const to = from + wide;
    const touching = notes.filter((n) => n.to + 8 > from && n.from - 8 < to);
    const line = Math.max(0, ...touching.map((n) => n.line + n.words.length));
    notes.push({ at, from, to, line, words });
  });
  const top = 12 + Math.max(0, ...notes.map((n) => n.line + n.words.length)) * 15;
  const y = (v: number): number => top + (1 - v / end) * HEIGHT;
  const band = judged
    .flatMap(({ expected }, i) => {
      if (!expected) return [];
      const [left, high, low] = [round(x0 + i * column), y(expected.high), y(expected.low)];
      return `M${left} ${round(high)}h${round(column)}V${round(low)}h${round(-column)}z`;
    })
    .join("");
  if (band !== "") draw.nodes.push({ tag: "path", attributes: { d: band, fill: p.quiet } });
  judged.forEach(({ expected }, i) => {
    if (!expected) return;
    const [left, right] = [x0 + i * column, x0 + (i + 1) * column];
    for (const v of [expected.low, expected.high])
      draw.line([left, y(v)], [right, y(v)], p.line, 2);
  });
  for (const v of [0, 0.5, 1]) {
    draw.line([x0, y(v * end)], [width - 8, y(v * end)], p.line, 1);
    draw.text(x0 - 8, y(v * end) + 4, labels.percent(v * end), { anchor: "end" });
  }

  for (const n of notes) {
    draw.line([n.at, n.line * 15 + 3], [n.at, y(0)], p.text, 1, { strokeDasharray: "2 3" });
    // Interrupts the line of an earlier change that would run through the words.
    if (notes.some((m) => m.at > n.from && m.at < n.to))
      draw.nodes.push({
        tag: "rect",
        attributes: {
          x: n.from - 2,
          y: n.line * 15,
          width: n.to - n.from + 4,
          height: n.words.length * 15,
          fill: p.ground,
        },
      });
    n.words.forEach((t, j) => draw.text(n.from, (n.line + j) * 15 + 11, t, { fill: p.text }));
  }

  // The line breaks at a period without cases.
  let path = "";
  judged.forEach(({ value }, i) => {
    if (value === undefined) return;
    const joined = i > 0 && judged[i - 1]?.value !== undefined;
    path += `${joined ? "L" : "M"}${round(x(i))} ${round(y(value))}`;
  });
  const group = o.group ?? 0;
  if (path !== "")
    draw.nodes.push({
      tag: "path",
      attributes: {
        d: path,
        fill: "none",
        stroke: inkOf(p, group),
        strokeWidth: 2,
        strokeLinejoin: "round",
      },
    });
  const ring = (at: number, middle: number, r: number): void => {
    draw.nodes.push({
      tag: "circle",
      attributes: { cx: at, cy: middle, r, fill: p.ground, stroke: p.text, strokeWidth: 1.75 },
    });
  };
  const dot = (at: number, middle: number): void => marker(draw, p, group, at, middle);
  // A period without cases has a short bar on the axis, so that it is not read as left out.
  const gap = (at: number, middle: number): void =>
    draw.line([at - 5, middle], [at + 5, middle], p.muted, 4);
  judged.forEach(({ value, unusual }, i) => {
    if (value === undefined) {
      gap(x(i), y(0));
      return;
    }
    if (unusual) ring(x(i), y(value), 10);
    const alone = judged[i - 1]?.value === undefined && judged[i + 1]?.value === undefined;
    if (column >= DENSE || unusual || alone) dot(x(i), y(value));
  });

  // As many period names as fit, counted back from the last one, which a reader looks for.
  const names = periods.map((d) => draw.wrap(d.label, width / 3));
  const widest = Math.max(0, ...names.flat().map((t) => draw.widthOf(t)));
  // The last name moves inwards at the edge, so the one before it needs that much more distance.
  const room = widest + 14 + Math.max(0, widest / 2 - 8 - column / 2);
  const every = Math.max(1, Math.ceil(room / column));
  let lowest = y(0) + 20;
  judged.forEach((d, i) => {
    const { label, rate, value, expected, unusual, change } = d;
    if ((periods.length - 1 - i) % every === 0)
      names[i]?.forEach((t, j) => {
        const line = y(0) + 20 + j * 15;
        draw.text(inside(draw, width, x(i), t), line, t, { anchor: "middle" });
        lowest = Math.max(lowest, line);
      });
    const said = [
      value === undefined ? labels.empty : labels.percent(value),
      labels.base(rate),
      expected &&
        `${labels.expected}: ${labels.percent(expected.low)} – ${labels.percent(expected.high)}`,
      unusual && labels.unusual,
      change,
    ];
    draw.hit(
      `period-${i}`,
      [x0 + i * column, top, column, HEIGHT],
      `${label}: ${said.filter(Boolean).join(", ")}`,
    );
  });
  const patch = (at: number, middle: number): void => {
    draw.nodes.push({
      tag: "rect",
      attributes: { x: at - 7, y: middle - 5, width: 14, height: 10, fill: p.quiet },
    });
  };
  const small = (at: number, middle: number): void => ring(at, middle, 6);
  const bottom = legend(
    draw,
    [
      { draw: dot, text: labels.value },
      ...(band === "" ? [] : [{ draw: patch, text: labels.expected }]),
      ...(judged.some((d) => d.unusual) ? [{ draw: small, text: labels.unusual }] : []),
      ...(judged.some((d) => d.value === undefined) ? [{ draw: gap, text: labels.empty }] : []),
    ],
    0,
    lowest + 26,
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
