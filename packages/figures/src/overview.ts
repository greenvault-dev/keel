// All conversations at a glance: one thin row each, in groups, from the start or lined up at a mark.
import { type Conversation, listened, type Span } from "@keel-kit/metrics/conversation";
import { invariant } from "@keel-kit/result/invariant";
import type { FigureDrawing } from "./drawing.ts";
import { canvas, clock, type FigureFrame, inkOf, legend, round, type TextStyle } from "./frame.ts";
import type { Ink } from "./paint.ts";
import { type Axis, drawAxis } from "./timeline.ts";

export interface OverviewGroup {
  readonly label: string;
  /** A short fact below the name, such as "40 conversations". */
  readonly note?: string;
  readonly conversations: readonly Conversation[];
}

export interface OverviewLabels {
  /** What the group's colour is, what the muted bars are, and what the ground of a row is. */
  readonly lead: string;
  readonly others: string;
  readonly quiet: string;
  /** What a thin line is: who spoke there is not known, such as "no speech recorded". */
  readonly unknown: string;
  /** What a tick is. Needed with `mark`. */
  readonly mark?: string;
  /** What the axis counts, such as "minutes from the start". */
  readonly axis: string;
  /** For conversations that cannot be shown, such as "3 without a time". */
  readonly leftOut: (count: number) => string;
}

export interface OverviewOptions extends FigureFrame {
  readonly labels: OverviewLabels;
  /** The speaker in the group's colour. */
  readonly lead: string;
  /** A kind of mark that is drawn as a tick, such as a goodbye: the first one of each conversation. */
  readonly mark?: string;
  /** Lines all conversations up at that mark instead of at the start. Those without it are left out. */
  readonly aligned?: boolean;
  /**
   * Kinds of marks at which listening stops, such as a handover to a person. A conversation whose `marks`
   * are not known is then a thin line throughout: pass `marks: []` when there were none.
   */
  readonly until?: readonly string[];
}

const ROW = 3.5;
const PITCH = 5;
const NAME: TextStyle = { size: 13, weight: 600 };

interface Row {
  readonly id: string;
  readonly label: string;
  /** In seconds on the axis. */
  readonly span: Span;
  /** Up to where a gap is a silence, on the axis. Before the span when no gap is known to be one. */
  readonly known: number;
  readonly tick: number | undefined;
  readonly zero: number;
  readonly tracks: readonly { readonly speaker: string; readonly spans: readonly Span[] }[];
}

/**
 * Shortest first within a group; lined up, by the time after the mark. Where speech may be missing, a row is
 * a thin line and not the ground that stands for silence.
 */
export function conversationOverview(
  groups: readonly OverviewGroup[],
  o: OverviewOptions,
): FigureDrawing {
  const { paint: p, width, labels } = o;
  invariant(
    o.mark === undefined || labels.mark !== undefined,
    "conversationOverview: the ticks need a name; pass labels.mark",
  );
  const draw = canvas(o);
  const { narrow, widthOf } = draw;
  let leftOut = 0;
  const blocks = groups.map((g) => {
    const rows = g.conversations.flatMap((c): Row[] => {
      const tracks = c.speech?.tracks ?? [];
      const length = c.seconds ?? c.ending?.at;
      const end = Math.max(length ?? 0, ...tracks.flatMap((t) => t.spans.map((s) => s.to)));
      const times = (c.marks ?? []).flatMap((m) =>
        m.kind === o.mark && m.at !== undefined ? [m.at] : [],
      );
      const tick = times.length > 0 ? Math.min(...times) : undefined;
      if (end <= 0 || (o.aligned === true && tick === undefined)) {
        leftOut++;
        return [];
      }
      const zero = o.aligned === true ? (tick ?? 0) : 0;
      const heard = listened({ ...c, seconds: end }, o.until);
      return [
        {
          id: c.id,
          label: `${g.label}, ${clock(end)}`,
          span: { from: -zero, to: end - zero },
          known: heard.ok ? heard.value - zero : Number.NEGATIVE_INFINITY,
          tick,
          zero,
          tracks,
        },
      ];
    });
    return { ...g, rows: rows.toSorted((a, b) => a.span.to - b.span.to) };
  });
  const all = blocks.flatMap((b) => b.rows);
  const from = Math.min(0, ...all.map((r) => r.span.from));
  const to = Math.max(1, ...all.map((r) => r.span.to));
  const nameWidth = narrow
    ? width
    : Math.min(
        width * 0.25,
        Math.max(0, ...groups.flatMap((g) => [widthOf(g.label, NAME), widthOf(g.note ?? "")])),
      );
  const left = narrow ? 0 : nameWidth + 20;
  const axis: Axis = {
    x: (s) => left + 1 + ((s - from) / (to - from)) * (width - left - 2),
    from,
    to,
    right: width,
  };
  const box = (s: Span, y: number, least: number): string => {
    const w = round(Math.max(least, axis.x(s.to) - axis.x(s.from)));
    return `M${round(axis.x(s.from))} ${round(y)}h${w}v${ROW}h${-w}z`;
  };

  let y = 4;
  const gridTop = narrow ? undefined : 0;
  blocks.forEach((b, g) => {
    const names = draw.wrap(b.label, nameWidth, NAME);
    const notes = b.note === undefined ? [] : draw.wrap(b.note, nameWidth);
    names.forEach((t, i) => draw.text(0, y + 10 + i * 16, t, { ...NAME, fill: p.text }));
    notes.forEach((t, i) => draw.text(0, y + 10 + (names.length + i) * 16, t));
    const textHeight = (names.length + notes.length) * 16;
    let row = narrow ? y + textHeight + 2 : y;
    const [unknown, ground, others, lead, ticks] = [[], [], [], [], []] as [
      string[],
      string[],
      string[],
      string[],
      string[],
    ];
    for (const r of b.rows) {
      if (r.known > r.span.from) ground.push(box({ from: r.span.from, to: r.known }, row, 1));
      if (r.known < r.span.to) {
        const start = axis.x(Math.max(r.known, r.span.from));
        unknown.push(
          `M${round(start)} ${round(row + ROW / 2 - 0.5)}H${round(axis.x(r.span.to))}v1H${round(start)}z`,
        );
      }
      for (const t of r.tracks)
        for (const s of t.spans)
          (t.speaker === o.lead ? lead : others).push(
            box({ from: s.from - r.zero, to: s.to - r.zero }, row, 0.5),
          );
      if (r.tick !== undefined && o.aligned !== true)
        ticks.push(`M${round(axis.x(r.tick) - 1)} ${round(row - 0.75)}h2v${PITCH}h-2z`);
      draw.hit(
        `row-${r.id}`,
        [axis.x(r.span.from), row - 0.75, axis.x(r.span.to) - axis.x(r.span.from), PITCH],
        r.label,
        { conversation: r.id, time: { from: r.span.from + r.zero, to: r.span.to + r.zero } },
      );
      row += PITCH;
    }
    for (const [d, fill, opacity] of [
      [unknown, p.muted, 1],
      // Long silences are what a reader looks for, and a row this thin needs more than the quiet fill.
      [ground, p.line, 1],
      // The pale bars would let the thin line through.
      [unknown.length > 0 ? others : [], p.ground, 1],
      [others, p.muted, 0.5],
      [lead, inkOf(p, g), 1],
      [ticks, p.text, 1],
    ] as const)
      if (d.length > 0)
        draw.nodes.push({
          tag: "path",
          attributes: { d: d.join(""), fill, ...(opacity === 1 ? {} : { opacity }) },
        });
    y = Math.max(row, narrow ? 0 : y + textHeight) + 14;
  });

  // The grid lies behind the rows, so it is drawn on its own and put first.
  const rowsDrawn = draw.nodes.splice(0);
  const bottom = drawAxis(draw, p, axis, y - 6, 0, gridTop);
  const grid = draw.nodes.splice(0);
  draw.nodes.push(...grid, ...rowsDrawn);
  if (o.aligned === true) draw.line([axis.x(0), 0], [axis.x(0), y - 6], p.text, 1);
  const words = draw.wrap(labels.axis, width - left);
  words.forEach((t, i) => draw.text(width, bottom + 18 + i * 16, t, { anchor: "end" }));
  const patch =
    (fill: Ink, opacity?: number) =>
    (x: number, at: number): void => {
      draw.nodes.push({
        tag: "rect",
        attributes: {
          x: x - 7,
          y: at - 4,
          width: 14,
          height: 8,
          rx: 1.5,
          fill,
          ...(opacity === undefined ? {} : { opacity }),
        },
      });
    };
  // The lead's colour is the group's, so its patch shows each of them.
  const inks = [...new Set(groups.map((_, g) => inkOf(p, g)))];
  const leads = (x: number, at: number): void => {
    inks.forEach((fill, i) => {
      const w = 14 / inks.length;
      draw.nodes.push({
        tag: "rect",
        attributes: { x: x - 7 + i * w, y: at - 4, width: w, height: 8, fill },
      });
    });
  };
  let end = legend(
    draw,
    [
      { draw: leads, text: labels.lead },
      { draw: patch(p.muted, 0.5), text: labels.others },
      { draw: patch(p.line), text: labels.quiet },
      ...(all.some((r) => r.known < r.span.to)
        ? [
            {
              draw: (x: number, at: number) => draw.line([x - 7, at], [x + 7, at], p.muted, 1),
              text: labels.unknown,
            },
          ]
        : []),
      ...(labels.mark === undefined
        ? []
        : [
            {
              draw: (x: number, at: number) => draw.line([x, at - 6], [x, at + 5], p.text, 2),
              text: labels.mark,
            },
          ]),
    ],
    0,
    bottom + 18 + words.length * 16 + 6,
    width,
  );
  if (leftOut > 0)
    for (const t of draw.wrap(labels.leftOut(leftOut), width)) {
      end += 18;
      draw.text(0, end, t);
    }
  return { width, height: Math.ceil(end + 10), label: o.label, nodes: draw.nodes, hits: draw.hits };
}
