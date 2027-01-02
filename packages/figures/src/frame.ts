// What every figure takes, and the few drawing steps they share. Internal apart from FigureFrame.

import { invariant } from "@keel-kit/result/invariant";
import { CHART_MARKS } from "@keel-kit/tokens";
import type { FigureHit, FigureNode, FigureStyle } from "./drawing.ts";
import type { FigurePaint, Ink } from "./paint.ts";
import { estimateText, type MeasureText, wrapText } from "./text.ts";

export interface FigureFrame {
  readonly paint: FigurePaint;
  /** In px, at least 240. Below 480 a figure takes its narrow layout. Draw for the width it is shown at. */
  readonly width: number;
  /** The text alternative for the whole figure: what it shows, in a sentence. */
  readonly label: string;
  /** Measures text in the real font. Without it widths are estimated, on the wide side. */
  readonly measure?: MeasureText;
}

const NARROW = 480;
const SMALLEST = 240;

export interface TextStyle {
  readonly size?: number;
  readonly weight?: 400 | 500 | 600;
  readonly fill?: Ink;
  readonly anchor?: "start" | "middle" | "end";
}

export interface Canvas {
  readonly nodes: FigureNode[];
  readonly hits: FigureHit[];
  readonly narrow: boolean;
  readonly widthOf: (text: string, style?: TextStyle) => number;
  readonly wrap: (text: string, width: number, style?: TextStyle) => string[];
  readonly text: (x: number, y: number, words: string, style?: TextStyle) => void;
  readonly line: (
    from: readonly [x: number, y: number],
    to: readonly [x: number, y: number],
    stroke: Ink,
    width: number,
    style?: FigureStyle,
  ) => void;
  /** A hit place, cut to the figure's width. */
  readonly hit: (
    id: string,
    box: readonly [x: number, y: number, width: number, height: number],
    label: string,
    about?: Pick<FigureHit, "conversation" | "time">,
  ) => void;
}

export const SIZE = 12;

export function canvas(o: FigureFrame): Canvas {
  const { paint, width } = o;
  invariant(width >= SMALLEST, `a figure is at least ${SMALLEST} px wide, but got ${width}`);
  const measure = o.measure ?? estimateText;
  const nodes: FigureNode[] = [];
  const hits: FigureHit[] = [];
  const widthOf = (words: string, { size = SIZE, weight = 400 }: TextStyle = {}): number =>
    measure(words, size, weight);
  return {
    nodes,
    hits,
    narrow: width < NARROW,
    widthOf,
    wrap: (words, space, style) => wrapText(words, space, (s) => widthOf(s, style)),
    text: (x, y, words, { size = SIZE, weight, fill = paint.muted, anchor } = {}) => {
      nodes.push({
        tag: "text",
        attributes: {
          x,
          y,
          fontFamily: paint.font,
          fontSize: size,
          ...(weight === undefined ? {} : { fontWeight: weight }),
          ...(anchor === undefined ? {} : { textAnchor: anchor }),
          fill,
        },
        text: words,
      });
    },
    line: ([x1, y1], [x2, y2], stroke, strokeWidth, style) => {
      nodes.push({ tag: "line", attributes: { x1, y1, x2, y2, stroke, strokeWidth, ...style } });
    },
    hit: (id, [x, y, w, height], label, about) => {
      const from = Math.max(0, x);
      hits.push({ id, x: from, y, width: Math.min(width, x + w) - from, height, label, ...about });
    },
  };
}

/** The colour of a group. Beyond three, groups are told apart by position and label. */
export const inkOf = (paint: FigurePaint, group: number): Ink => paint.series[group] ?? paint.text;

/** The mark of a group in its colour and, for eyes that do not tell the colours apart, its own shape. */
export function marker(
  draw: Canvas,
  paint: FigurePaint,
  group: number,
  x: number,
  y: number,
): void {
  const style = { fill: inkOf(paint, group), stroke: paint.ground, strokeWidth: 2 };
  const shape = CHART_MARKS[group]?.marker ?? "circle";
  if (shape === "circle")
    draw.nodes.push({ tag: "circle", attributes: { cx: x, cy: y, r: 6, ...style } });
  else if (shape === "square")
    draw.nodes.push({
      tag: "rect",
      attributes: { x: x - 5.5, y: y - 5.5, width: 11, height: 11, rx: 1.5, ...style },
    });
  else
    draw.nodes.push({
      tag: "path",
      attributes: {
        d: `M${round(x)} ${round(y - 7)}l7 12h-14z`,
        strokeLinejoin: "round",
        ...style,
      },
    });
}

const ENDS = [0.1, 0.2, 0.3, 0.4, 0.6, 0.8, 1];

/** The end of a scale of shares that holds `most`. Its half is a whole number of percent too. */
export const scaleEnd = (most: number): number => ENDS.find((e) => e >= most) ?? 1;

/** How far marks of one cluster stand apart. */
export const MARK_STEP = 12;

/** Groups what would cover each other: neighbours on one line that are closer than a mark is wide. */
export function clusters<T>(
  items: readonly T[],
  at: (item: T) => number,
): readonly (readonly T[])[] {
  const out: T[][] = [];
  for (const item of items.toSorted((a, b) => at(a) - at(b))) {
    const cluster = out.at(-1);
    const before = cluster?.at(-1);
    if (cluster && before !== undefined && at(item) - at(before) < MARK_STEP - 1)
      cluster.push(item);
    else out.push([item]);
  }
  return out;
}

/** Tried in this order: two lines, if need be with a shorter scale, and three lines as a last step. */
const BESIDE = [
  { part: 1, lines: 2 },
  { part: 0.85, lines: 2 },
  { part: 0.7, lines: 2 },
  { part: 1, lines: 3 },
] as const;

/**
 * The width for names beside a scale: what they need, or less when they can wrap so that about `scale` px are
 * left of `room`. Undefined when they belong above the scale.
 */
export function besideScale(
  draw: Canvas,
  names: readonly string[],
  style: TextStyle,
  o: { readonly most: number; readonly room: number; readonly scale: number },
): number | undefined {
  if (draw.narrow) return undefined;
  const needed = Math.max(0, ...names.map((n) => draw.widthOf(n, style)));
  for (const { part, lines } of BESIDE) {
    const width = Math.min(needed, o.most, o.room - o.scale * part);
    if (width < Math.min(needed, 90)) continue;
    if (names.every((n) => draw.wrap(n, width, style).length <= lines)) return width;
  }
  return undefined;
}

/** Path data is written as given, so its numbers are rounded here. */
export const round = (n: number): number => Math.round(n * 100) / 100;

export interface LegendItem {
  readonly draw: (x: number, y: number) => void;
  readonly text: string;
  /** False keeps its place empty, so that switching it on moves nothing. Default true. */
  readonly shown?: boolean;
}

/** What the marks mean, in one line or as many as it takes. Returns the last baseline. */
export function legend(
  draw: Canvas,
  items: readonly LegendItem[],
  left: number,
  top: number,
  width: number,
): number {
  let x = left + 8;
  let y = top;
  for (const item of items) {
    const need = 14 + draw.widthOf(item.text);
    if (x > left + 8 && x + need > width) {
      x = left + 8;
      y += 20;
    }
    const shown = item.shown ?? true;
    if (shown) item.draw(x, y - 4);
    draw.wrap(item.text, width - x - 14).forEach((t, i) => {
      if (i > 0) y += 16;
      if (shown) draw.text(x + 14, y, t);
    });
    x += need + 20;
  }
  return y;
}

/** Steps of a seconds axis that leave room for their labels. */
export function everySeconds(span: number, px: number, room = 56): number {
  const steps = [0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200];
  return steps.find((s) => (s / span) * px >= room) ?? span;
}

/** The times of an axis from 0 to `upTo`. Words near an edge move inwards, so the steps leave room for that. */
export function secondsAxis(
  draw: Canvas,
  o: {
    readonly x: (seconds: number) => number;
    readonly upTo: number;
    readonly y: number;
    readonly width: number;
    readonly words: (seconds: number) => string;
  },
): void {
  const widest = Math.max(...[0, o.upTo].map((s) => draw.widthOf(o.words(s))));
  const room = Math.max(44, widest + Math.max(0, widest / 2 - 8) + 12);
  const every = everySeconds(o.upTo, o.x(o.upTo) - o.x(0), room);
  for (let s = 0; s <= o.upTo + 1e-9; s += every) {
    const words = o.words(s);
    draw.text(inside(draw, o.width, o.x(s), words), o.y, words, { anchor: "middle" });
  }
}

/** The middle of a text at `at`, moved so that it stays within the figure. */
export function inside(draw: Canvas, width: number, at: number, words: string): number {
  const half = draw.widthOf(words) / 2;
  return Math.min(width - half, Math.max(half, at));
}

export const clock = (seconds: number): string => {
  const s = Math.abs(Math.round(seconds));
  const sign = seconds < 0 && s > 0 ? "\u2212" : "";
  return `${sign}${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};
