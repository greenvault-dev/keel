// What strips share: marks with their labels, silences with their seconds, and the axis under them. Internal.
import {
  type Conversation,
  listened,
  type Silence,
  type SilenceOptions,
  silences,
  type UnmeasuredKind,
} from "@keel-kit/metrics/conversation";
import type { FigureNode } from "./drawing.ts";
import { type Canvas, clock, everySeconds, round } from "./frame.ts";
import type { FigurePaint, FigureTone } from "./paint.ts";

/** Names of marks by kind. Without a tone a mark is shown without judgement. */
export type MarkLabels = Readonly<
  Record<string, { readonly text: string; readonly tone?: FigureTone }>
>;

/** A label without room on the axis, or something without a time. It is listed below. */
export interface Listed {
  readonly at?: number;
  readonly text: string;
}

/**
 * The silences to mark. Listed instead: why the gaps are no silences, also when none were asked for, and
 * marks without a time.
 */
export function quietParts(
  c: Conversation,
  silence: SilenceOptions | undefined,
  labels: {
    readonly marks?: MarkLabels;
    readonly undated: string;
    readonly unmeasured: (reason: UnmeasuredKind) => string;
  },
  listed: Listed[],
): readonly Silence[] {
  const found = silence && silences(c, silence);
  const gaps = found ?? (c.speech && listened(c));
  // A length that is not known only matters when silences were asked for.
  if (gaps && !gaps.ok && (found || gaps.error.kind !== "no_length"))
    listed.push({ text: labels.unmeasured(gaps.error.kind) });
  for (const m of c.marks ?? [])
    if (m.at === undefined)
      listed.push({ text: `${labels.marks?.[m.kind]?.text ?? m.kind} (${labels.undated})` });
  return found?.ok ? found.value : [];
}

export interface Axis {
  readonly x: (seconds: number) => number;
  readonly from: number;
  readonly to: number;
  /** Where labels must end. */
  readonly right: number;
}

export interface Flag {
  readonly id: string;
  readonly at: number;
  readonly label: string;
  /** Absent when the label has no room. */
  readonly text?: string;
  readonly tone?: FigureTone;
  readonly flip: boolean;
  readonly start: number;
  readonly end: number;
  readonly row: number;
}

/** What an axis keeps free at both edges, so that a mark at the very start or end is drawn whole. */
export const EDGE = 6;

const FLAG_ROW = 18;
export const flagsHeight = (flags: readonly Flag[]): number =>
  flags.length === 0 ? 4 : (Math.max(...flags.map((f) => f.row)) + 1) * FLAG_ROW + 8;

/** Places the labels of marks from left to right. A further row opens only when two would touch. */
export function placeFlags(
  draw: Canvas,
  axis: Axis,
  marks: Conversation["marks"],
  labels: MarkLabels | undefined,
  listed: Listed[],
): readonly Flag[] {
  const ends: number[] = [];
  return (marks ?? [])
    .flatMap(({ kind, at }, i) => (at === undefined ? [] : [{ kind, at, i }]))
    .filter(({ at }) => at >= axis.from && at <= axis.to)
    .toSorted((a, b) => a.at - b.at)
    .map(({ kind, at, i }): Flag => {
      const { text, tone } = labels?.[kind] ?? { text: kind };
      const x = axis.x(at);
      const width = draw.widthOf(text, { weight: 500 }) + 14;
      const fits = x - 5 + width <= axis.right;
      const flip = !fits && x + 5 - width >= 0;
      const shown = fits || flip;
      if (!shown) listed.push({ at, text });
      const start = flip ? x + 5 - width : x - 5;
      const end = shown ? start + width : x + 5;
      let row = ends.findIndex((e) => e + 8 <= start);
      if (row < 0) row = ends.push(0) - 1;
      ends[row] = end;
      return {
        id: `mark-${i}`,
        at,
        label: text,
        ...(shown ? { text } : {}),
        ...(tone === undefined ? {} : { tone }),
        flip,
        start,
        end,
        row,
      };
    });
}

/** Draws the marks down to `bottom`, over everything drawn before. */
export function drawFlags(
  draw: Canvas,
  p: FigurePaint,
  axis: Axis,
  flags: readonly Flag[],
  top: number,
  bottom: number,
  conversation: string,
): void {
  // From the top row down, so that a label can interrupt the line of a mark above it.
  for (const f of flags.toSorted((a, b) => a.row - b.row)) {
    const x = axis.x(f.at);
    const y = top + f.row * FLAG_ROW + 4;
    const ink = f.tone === undefined ? p.text : p.tone[f.tone];
    draw.line([x, y + 11], [x, bottom], p.ground, 4);
    draw.line([x, y + 11], [x, bottom], ink, 1.5);
    draw.nodes.push({
      tag: "path",
      attributes: { d: `M${round(x)} ${round(y)}l5 5-5 5-5-5z`, fill: ink },
    });
    if (f.text !== undefined) {
      const crossed = flags.some((g) => {
        const line = axis.x(g.at);
        return g.row < f.row && line > f.start && line < f.end;
      });
      if (crossed)
        draw.nodes.push({
          tag: "rect",
          attributes: {
            x: f.flip ? f.start : x + 6,
            y: y - 3,
            width: f.end - f.start - 11,
            height: 16,
            fill: p.ground,
          },
        });
      draw.text(x + (f.flip ? -9 : 9), y + 9, f.text, {
        fill: p.text,
        weight: 500,
        anchor: f.flip ? "end" : "start",
      });
    }
    draw.hit(f.id, [f.start, y - 4, f.end - f.start, 18], f.label, {
      conversation,
      time: { from: f.at, to: f.at },
    });
  }
}

/**
 * Silences as a quiet ground with their seconds, in the widest part that no mark crosses. Returned, not
 * drawn, so that they can lie behind the voices.
 */
export function silenceNodes(
  draw: Canvas,
  p: FigurePaint,
  axis: Axis,
  quiet: readonly Silence[],
  o: {
    readonly top: number;
    readonly height: number;
    readonly baseline: number;
    readonly flags: readonly Flag[];
    readonly seconds: (s: number) => string;
    readonly name: string;
    readonly conversation: string;
    readonly listed: Listed[];
  },
): readonly FigureNode[] {
  const behind: FigureNode[] = [];
  quiet.forEach((s, i) => {
    if (s.to <= axis.from || s.from >= axis.to) return;
    const a = axis.x(Math.max(axis.from, s.from));
    const b = axis.x(Math.min(axis.to, s.to));
    const words = o.seconds(s.to - s.from);
    behind.push({
      tag: "rect",
      attributes: {
        x: a,
        y: o.top,
        width: b - a,
        height: o.height,
        rx: Math.min(p.radius, 6),
        fill: p.quiet,
      },
    });
    draw.hit(`silence-${i}`, [a, o.top, b - a, o.height], words, {
      conversation: o.conversation,
      time: { from: s.from, to: s.to },
    });
    const cuts = [a, ...o.flags.map((f) => axis.x(f.at)).filter((m) => m > a && m < b), b];
    const parts = cuts.slice(1).map((to, j) => ({ from: cuts[j] ?? a, to }));
    const part = parts.toSorted((m, n) => n.to - n.from - (m.to - m.from))[0];
    const need = draw.widthOf(words, { weight: 600 }) + 10;
    if (part && need <= part.to - part.from)
      draw.text((part.from + part.to) / 2, o.baseline, words, {
        anchor: "middle",
        weight: 600,
        fill: p.text,
      });
    else o.listed.push({ at: s.from, text: `${words} ${o.name}` });
  });
  return behind;
}

/** The axis line with its times. `zero` is where the clock reads 0:00. Returns the last baseline. */
export function drawAxis(
  draw: Canvas,
  p: FigurePaint,
  axis: Axis,
  y: number,
  zero = 0,
  grid?: number,
): number {
  const px = axis.x(axis.to) - axis.x(axis.from);
  const every = Math.max(1, everySeconds(axis.to - axis.from, px));
  draw.line([axis.x(axis.from), y], [axis.x(axis.to), y], p.line, 1);
  const first = Math.ceil((axis.from - zero) / every - 1e-9) * every;
  for (let s = first; s + zero <= axis.to + 1e-9; s += every) {
    const x = axis.x(s + zero);
    const half = draw.widthOf(clock(s)) / 2;
    const anchor = x + half > axis.right ? "end" : x - half < 0 ? "start" : "middle";
    if (grid !== undefined) draw.line([x, grid], [x, y], p.line, 1);
    draw.text(x, y + 16, clock(s), { anchor });
  }
  return y + 16;
}

/** Writes what had no room or no time, in order of time. Returns the last baseline. */
export function drawListed(
  draw: Canvas,
  listed: readonly Listed[],
  left: number,
  top: number,
  width: number,
): number {
  let y = top;
  const last = Number.MAX_VALUE;
  for (const { at, text } of listed.toSorted((a, b) => (a.at ?? last) - (b.at ?? last)))
    for (const line of draw.wrap(at === undefined ? text : `${clock(at)} ${text}`, width - left)) {
      y += 16;
      draw.text(left, y, line);
    }
  return y;
}
