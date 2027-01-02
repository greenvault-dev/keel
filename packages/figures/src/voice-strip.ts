// The voice strip: one conversation in one lane, made to be stacked on a shared clock.
import {
  type Conversation,
  type SilenceOptions,
  type Span,
  type UnmeasuredKind,
} from "@keel-kit/metrics/conversation";
import { invariant } from "@keel-kit/result/invariant";
import type { FigureDrawing } from "./drawing.ts";
import { canvas, type FigureFrame, inkOf, round } from "./frame.ts";
import {
  type Axis,
  drawAxis,
  drawFlags,
  drawListed,
  EDGE,
  flagsHeight,
  type Listed,
  type MarkLabels,
  placeFlags,
  quietParts,
  silenceNodes,
} from "./timeline.ts";

export interface VoiceStripLabels {
  /** Names of the speakers by their key in the data, for the hit places. A missing one shows the key. */
  readonly speakers: Readonly<Record<string, string>>;
  /** A length of time, such as "3.2 s". */
  readonly seconds: (seconds: number) => string;
  /** Names of marks by kind. A missing one shows the kind. */
  readonly marks?: MarkLabels;
  /** The word for a silence that is listed below the strip, such as "silence". */
  readonly silence: string;
  /** For a mark without a time, such as "time not known". */
  readonly undated: string;
  /** Why the gaps are no silences, such as "Some speech is missing, so a gap may not be a silence". */
  readonly unmeasured: (reason: UnmeasuredKind) => string;
}

/** How loud one speaker was: one value from 0 to 1 for every `every` seconds, from the start. */
export interface Loudness {
  readonly every: number;
  readonly values: readonly number[];
}

export interface VoiceStripOptions extends FigureFrame {
  readonly labels: VoiceStripLabels;
  /** The speaker in the group's colour. The others are drawn lower and in a muted ink. */
  readonly lead: string;
  /** Which group's colour the lead has, from 0. Default 0. */
  readonly group?: number;
  /** The second of this conversation where the clock reads 0:00, such as the time of a mark. Default 0. */
  readonly zero?: number;
  /**
   * What the strip shows, in seconds before (negative) and after the zero. Strips with the same clock and
   * width line up. Default: the whole conversation.
   */
  readonly clock?: Span;
  /** Whether the times stand under the strip. Default true; in a stack only the last one needs them. */
  readonly axis?: boolean;
  /** Which silences are marked. Without it none are. */
  readonly silence?: SilenceOptions;
  /** Gives the bars heights, by speaker. Without it they are plain. */
  readonly loudness?: Readonly<Record<string, Loudness>>;
}

const LANE = 32;
const BAR = 3.5;
const GAP = 1.5;

/** One bar for every few px of a span, as high as the loudest moment in it. */
function bars(span: Span, axis: Axis, loud: Loudness, height: number, middle: number): string {
  const [a, b] = [axis.x(span.from), axis.x(span.to)];
  const count = Math.max(1, Math.round((b - a) / (BAR + GAP)));
  const step = (b - a) / count;
  const perBar = (span.to - span.from) / count;
  let d = "";
  for (let i = 0; i < count; i++) {
    const from = Math.floor((span.from + i * perBar) / loud.every);
    const to = Math.max(from + 1, Math.ceil((span.from + (i + 1) * perBar) / loud.every));
    const most = Math.max(0, ...loud.values.slice(from, to));
    const h = Math.max(2, Math.min(1, most) * height);
    const w = Math.max(0.5, step - GAP);
    d += `M${round(a + i * step)} ${round(middle - h / 2)}h${round(w)}v${round(h)}h${round(-w)}z`;
  }
  return d;
}

/**
 * One conversation as one lane, without a name, so that a page can put its own words beside it. Several with
 * the same `clock` and width line up at their zero. The first hit, `conversation`, is the whole visible stretch:
 * a page that moves a playhead over the strip takes its place and its seconds from there.
 */
export function voiceStrip(c: Conversation, o: VoiceStripOptions): FigureDrawing {
  const { paint: p, width, labels } = o;
  const draw = canvas(o);
  const zero = o.zero ?? 0;
  const tracks = c.speech?.tracks ?? [];
  const last = Math.max(c.seconds ?? 0, ...tracks.flatMap((t) => t.spans.map((s) => s.to)));
  const from = zero + (o.clock?.from ?? -zero);
  const to = o.clock ? zero + o.clock.to : last;
  invariant(
    to > from,
    "voiceStrip: the strip has no length; pass a clock or a conversation with times",
  );
  const axis: Axis = {
    x: (s) => EDGE + ((s - from) / (to - from)) * (width - 2 * EDGE),
    from,
    to,
    right: width,
  };
  const listed: Listed[] = [];
  const quiet = quietParts(c, o.silence, labels, listed);
  const flags = placeFlags(draw, axis, c.marks, labels.marks, listed);
  const top = flagsHeight(flags);
  const middle = top + LANE / 2;
  const cut = (s: Span): Span => ({ from: Math.max(from, s.from), to: Math.min(to, s.to) });

  // The line under the voices is as long as the conversation.
  const whole = cut({ from: 0, to: c.seconds ?? last });
  if (whole.to > whole.from) {
    const [a, b] = [axis.x(whole.from), axis.x(whole.to)];
    draw.line([a, middle], [b, middle], p.line, 1);
    // First, so that the smaller places lie on top of it.
    draw.hit("conversation", [a, top, b - a, LANE], o.label, { conversation: c.id, time: whole });
  }
  if (quiet.length > 0) {
    // Over the line, so that it does not run through the seconds.
    const over = draw.nodes.length;
    const grounds = silenceNodes(draw, p, axis, quiet, {
      top,
      height: LANE,
      baseline: middle + 4,
      flags,
      seconds: labels.seconds,
      name: labels.silence,
      conversation: c.id,
      listed,
    });
    draw.nodes.splice(over, 0, ...grounds);
  }

  // The lead comes last and so lies on top where voices overlap.
  const order = tracks.toSorted(
    (a, b) => Number(a.speaker === o.lead) - Number(b.speaker === o.lead),
  );
  for (const { speaker, spans } of order) {
    const lead = speaker === o.lead;
    const height = lead ? 24 : 14;
    const loud = o.loudness?.[speaker];
    const d = spans
      .map(cut)
      .filter((s) => s.to > s.from)
      .map((s) => {
        if (loud) return bars(s, axis, loud, lead ? LANE - 4 : LANE - 10, middle);
        const w = Math.max(1, axis.x(s.to) - axis.x(s.from) - 1);
        return `M${round(axis.x(s.from))} ${round(middle - height / 2)}h${round(w)}v${height}h${round(-w)}z`;
      })
      .join("");
    if (d === "") continue;
    // The pale bars would let the line under them through.
    if (!lead) draw.nodes.push({ tag: "path", attributes: { d, fill: p.ground } });
    draw.nodes.push({
      tag: "path",
      attributes: {
        d,
        fill: lead ? inkOf(p, o.group ?? 0) : p.muted,
        ...(lead ? {} : { opacity: 0.6 }),
      },
    });
    const i = tracks.findIndex((t) => t.speaker === speaker);
    spans.forEach((s, j) => {
      const seen = cut(s);
      if (seen.to <= seen.from) return;
      const x = axis.x(seen.from);
      draw.hit(
        `speech-${i}-${j}`,
        [x, top, axis.x(seen.to) - x, LANE],
        labels.speakers[speaker] ?? speaker,
        { conversation: c.id, time: s },
      );
    });
  }
  drawFlags(draw, p, axis, flags, 0, top + LANE, c.id);
  // Where the conversation ended, when the clock runs on.
  if (c.seconds !== undefined && c.seconds > from && c.seconds < to)
    draw.line([axis.x(c.seconds), top + 4], [axis.x(c.seconds), top + LANE - 4], p.muted, 1.5);
  let y = top + LANE + 4;
  if (o.axis ?? true) y = drawAxis(draw, p, axis, y, zero) + 6;
  if (listed.length > 0)
    y =
      drawListed(
        draw,
        listed.map((l) => (l.at === undefined ? l : { ...l, at: l.at - zero })),
        0,
        y,
        width,
      ) + 6;
  return { width, height: Math.ceil(y), label: o.label, nodes: draw.nodes, hits: draw.hits };
}
