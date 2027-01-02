// The strip: one conversation on a seconds axis, with a lane for each voice and one for the steps.
import {
  type Conversation,
  type SilenceOptions,
  type StepOutcome,
  type UnmeasuredKind,
} from "@keel-kit/metrics/conversation";
import type { FigureDrawing } from "./drawing.ts";
import { type Canvas, canvas, type FigureFrame, inkOf, round } from "./frame.ts";
import type { FigurePaint } from "./paint.ts";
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

/** All words of the figure, in the reader's language. */
export interface StripLabels {
  /** Names of the speakers by their key in the data. A missing one shows the key. */
  readonly speakers: Readonly<Record<string, string>>;
  /** The name of the steps' lane. */
  readonly steps: string;
  /** A length of time, such as "3.2 s". */
  readonly seconds: (seconds: number) => string;
  /** Names of marks by kind. A missing one shows the kind. */
  readonly marks?: MarkLabels;
  /** What is added to the name of a step that did not simply work. */
  readonly outcomes: Readonly<Record<Exclude<StepOutcome, "ok">, string>>;
  /** The word for a silence that is listed below the axis, such as "silence". */
  readonly silence: string;
  /** For a step or mark without a time, such as "time not known". */
  readonly undated: string;
  /** Why the gaps are no silences, such as "Some speech is missing, so a gap may not be a silence". */
  readonly unmeasured: (reason: UnmeasuredKind) => string;
}

export interface StripOptions extends FigureFrame {
  readonly labels: StripLabels;
  /** The speaker in the group's colour; the others are muted. Without it each speaker has a colour. */
  readonly lead?: string;
  /** Which group's colour the lead has, from 0. Default 0. */
  readonly group?: number;
  /** Which silences are marked. Without it none are. */
  readonly silence?: SilenceOptions;
  /** The end of the axis. Give several strips the same one, and they share a clock. */
  readonly seconds?: number;
}

const BAR = 14;

/** The shape carries the outcome: a dot, a ring with a bar, a cross in a ring, or an open ring. */
function outcome(draw: Canvas, p: FigurePaint, x: number, y: number, how: StepOutcome): void {
  const ink = how === "failed" ? p.tone.danger : p.text;
  const crossed = how === "failed" || how === "refused";
  draw.nodes.push({
    tag: "circle",
    attributes: {
      cx: x,
      cy: y,
      r: crossed ? 6 : 4,
      fill: how === "ok" ? ink : p.ground,
      stroke: ink,
      strokeWidth: 1.75,
    },
  });
  if (!crossed) return;
  const [a, b] = [round(x - 2.5), round(y)];
  draw.nodes.push({
    tag: "path",
    attributes: {
      d: how === "failed" ? `M${a} ${round(b - 2.5)}l5 5m0-5l-5 5` : `M${a} ${b}h5`,
      fill: "none",
      stroke: ink,
      strokeWidth: 1.75,
      strokeLinecap: "round",
    },
  });
}

/** The last second anything in the conversation is known to reach. 0 when no time is known. */
export const lastSecond = (c: Conversation): number =>
  Math.max(
    c.seconds ?? 0,
    c.ending?.at ?? 0,
    ...(c.speech?.tracks ?? []).flatMap((t) => t.spans.map((s) => s.to)),
    ...(c.steps ?? []).map((s) => (s.at === undefined ? 0 : s.at + (s.seconds ?? 0))),
    ...(c.marks ?? []).map((m) => m.at ?? 0),
  );

/**
 * One conversation. What is not known is not drawn, and a label that does not fit is listed below the axis
 * with its time. Without any time everything is listed.
 */
export function conversationStrip(c: Conversation, o: StripOptions): FigureDrawing {
  const { paint: p, width, labels } = o;
  const draw = canvas(o);
  const { narrow, widthOf } = draw;
  const steps = c.steps ?? [];
  const tracks = c.speech?.tracks ?? [];
  const listed: Listed[] = [];
  const stepText = (name: string, how: StepOutcome): string =>
    how === "ok" ? name : `${name}: ${labels.outcomes[how]}`;
  const total = Math.max(o.seconds ?? 0, lastSecond(c));

  const quiet = quietParts(c, o.silence, labels, listed);
  for (const s of steps)
    if (s.at === undefined)
      listed.push({ text: `${stepText(s.name, s.outcome)} (${labels.undated})` });

  let y = 0;
  if (total > 0) {
    const names = [
      ...tracks.map((t) => labels.speakers[t.speaker] ?? t.speaker),
      ...(c.steps ? [labels.steps] : []),
    ];
    const nameWidth = Math.min(width * 0.25, Math.max(0, ...names.map((n) => widthOf(n))));
    const left = narrow || names.length === 0 ? 0 : nameWidth + 16;
    const x = (s: number): number => left + EDGE + (s / total) * (width - left - 2 * EDGE);
    const axis: Axis = { x, from: 0, to: total, right: width };
    const flags = placeFlags(draw, axis, c.marks, labels.marks, listed);

    // Each lane's bar. In the narrow layout its name stands above it.
    const lanes: number[] = [];
    let next = flagsHeight(flags);
    for (const name of names) {
      const lines = draw.wrap(name, narrow ? width : nameWidth);
      const bar = narrow ? next + lines.length * 15 + 2 : next;
      lines.forEach((t, i) => draw.text(0, next + (narrow ? 10 : 11) + i * 15, t));
      lanes.push(bar);
      next = narrow ? bar + BAR + 8 : bar + Math.max(BAR + 12, lines.length * 15 + 6);
    }
    const top = lanes[0] ?? next;
    const bottom = (lanes.at(-1) ?? next - BAR) + BAR + 8;
    const speechBottom = (lanes[tracks.length - 1] ?? top) + BAR;

    if (quiet.length > 0) {
      // Clear of the name above the bar in the narrow layout.
      const over = narrow ? 2 : 4;
      const behind = silenceNodes(draw, p, axis, quiet, {
        top: top - over,
        height: speechBottom - top + 2 * over,
        // Between the narrow lanes stand their names, so the seconds go beside the first bar.
        baseline: narrow ? top + 11 : (top + speechBottom) / 2 + 4,
        flags,
        seconds: labels.seconds,
        name: labels.silence,
        conversation: c.id,
        listed,
      });
      draw.nodes.unshift(...behind);
    }

    tracks.forEach((t, i) => {
      const led = t.speaker === o.lead ? inkOf(p, o.group ?? 0) : p.muted;
      const ink = o.lead === undefined ? (p.series[i] ?? p.muted) : led;
      t.spans.forEach((s, j) => {
        const box = [
          x(s.from),
          lanes[i] ?? top,
          Math.max(2, x(s.to) - x(s.from) - 1),
          BAR,
        ] as const;
        draw.nodes.push({
          tag: "rect",
          attributes: {
            x: box[0],
            y: box[1],
            width: box[2],
            height: BAR,
            rx: Math.min(p.radius, 4),
            fill: ink,
          },
        });
        draw.hit(`speech-${i}-${j}`, box, names[i] ?? t.speaker, {
          conversation: c.id,
          time: s,
        });
      });
    });

    drawFlags(draw, p, axis, flags, 0, bottom, c.id);
    if (c.steps) {
      const middle = (lanes.at(-1) ?? top) + BAR / 2;
      draw.line([x(0), middle], [x(c.seconds ?? total), middle], p.line, 1);
      const dated = steps
        .flatMap((s, i) => (s.at === undefined ? [] : [{ ...s, at: s.at, i }]))
        .toSorted((a, b) => a.at - b.at);
      dated.forEach((s, j) => {
        const end = s.at + (s.seconds ?? 0);
        const [from, to] = [x(s.at), x(end)];
        draw.line([from, middle], [to, middle], p.text, 3, { strokeLinecap: "round" });
        outcome(draw, p, to, middle, s.outcome);
        const words = stepText(s.name, s.outcome);
        draw.hit(`step-${s.i}`, [from - 6, middle - 10, to - from + 12, 20], words, {
          conversation: c.id,
          time: { from: s.at, to: end },
        });
        // The name stands right of the step when neither the next step nor a mark is in the way.
        const following = dated[j + 1];
        const room = Math.min(
          following ? x(following.at) - 10 : width,
          ...flags.map((f) => x(f.at) - 4).filter((m) => m > to - 2),
        );
        const need = widthOf(words);
        if (to + 10 + need > room) listed.push({ at: s.at, text: words });
        else {
          draw.line([to + 8, middle], [to + 12 + need, middle], p.ground, 4);
          draw.text(to + 10, middle + 4, words, { fill: p.text });
        }
      });
    }

    // On a shared clock a shorter conversation shows where it ended.
    if (c.seconds !== undefined && c.seconds < total)
      draw.line([x(c.seconds), top - 4], [x(c.seconds), bottom + 4], p.muted, 1.5);
    y = drawAxis(draw, p, axis, bottom);
  }
  if (listed.length > 0) y = drawListed(draw, listed, 0, y + (total > 0 ? 6 : 0), width);
  return {
    width,
    height: Math.ceil(y + 6),
    label: o.label,
    nodes: draw.nodes,
    hits: draw.hits,
  };
}
