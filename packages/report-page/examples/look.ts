import {
  type FigureDrawing,
  type FigureFrame,
  type FigurePaint,
  figureSvg,
  type OverviewOptions,
  type RateGroupsOptions,
  type RateRowsOptions,
  variablePaint,
  voiceStrip,
} from "@keel-kit/figures";
import type { Rate } from "@keel-kit/metrics";
import type { Conversation } from "@keel-kit/metrics/conversation";
import {
  type Content,
  type FigureFrameOptions,
  type ListeningClip,
  listening,
  type Paper,
  paperWidth,
  trusted,
} from "@keel-kit/report-page";
import { resolveTheme, type Theme } from "@keel-kit/theme";
import { themePreset } from "@keel-kit/theme/authoring";

export const THEME: Theme = themePreset("paper");
export const PAPER: Paper = { format: "A4" };
const PAINT: FigurePaint = variablePaint({
  radius: resolveTheme(THEME, "light", "desktop").tokens.radius,
});

type Views = Pick<FigureFrameOptions, "figure" | "narrow" | "paper">;

/** Draws a figure for the desktop, a phone and paper. `half` is for one of two columns. */
export function views(
  label: string,
  draw: (frame: FigureFrame) => FigureDrawing,
  column: "full" | "half" = "full",
): Views {
  const at = (width: number) => trusted(figureSvg(draw({ paint: PAINT, label, width })));
  return column === "full"
    ? { figure: at(930), narrow: at(294), paper: at(paperWidth(PAPER)) }
    : { figure: at(430), narrow: at(294), paper: at(290) };
}

export const percent = (share: number): string => `${Math.round(share * 100)}%`;
export const count = (rate: Rate): string => `${rate.k} of ${rate.n}`;
export const shareOf = (rate: Rate): string => percent(rate.k / rate.n);
export const points = (difference: number): string => {
  const whole = Math.round(difference * 100);
  return whole === 0 ? "±0" : `${whole < 0 ? "−" : "+"}${Math.abs(whole)}`;
};
export const seconds = (value: number): string => `${value} s`;
export const withUnit = (value: number): string => `${value.toFixed(1)} s`;

export const GROUP_LABELS: RateGroupsOptions["labels"] = {
  count,
  percent,
  empty: "no data",
  interval: "95% range",
};
export const ROW_LABELS: RateRowsOptions["labels"] = {
  base: (rate) => `${count(rate)} ${rate.base ?? "calls"}`,
  percent,
  points: (difference) => `${points(difference)} points`,
  unclear: "no clear change",
  empty: "no data",
  now: "now",
  before: "before",
  interval: "95% range",
};
export const OVERVIEW_LABELS: OverviewOptions["labels"] = {
  lead: "Assistant",
  others: "Caller",
  quiet: "Nobody speaks",
  unknown: "no speech recorded",
  mark: "Goodbye",
  axis: "minutes from the start",
  leftOut: (n) => `${n} without a goodbye`,
};

export type Line = readonly [
  speaker: "caller" | "assistant",
  from: number,
  to: number,
  text: string,
  /** A few words above the strip where this line begins. */
  mark?: string,
];

interface Excerpt {
  readonly name: string;
  readonly note: string;
  /** When the clock reads 0:00: the same moment in every excerpt. */
  readonly zero: number;
  readonly lines: readonly Line[];
  /** When the excerpt ends, if that is later than the last line. */
  readonly end?: number;
  /** The colour of the version, from 0. */
  readonly group: number;
}

const SPEAKERS = { caller: "Caller", assistant: "Assistant" } as const;

/**
 * Short excerpts under each other on one clock, with their words to read. With `sound`, a data URL of the
 * same stretch, each would also have a button to listen: see "Sound" in the README.
 */
export function excerpts(
  id: string,
  read: string,
  print: "open" | "omit",
  all: readonly Excerpt[],
): Content {
  const endOf = (e: Excerpt): number => e.end ?? Math.max(...e.lines.map(([, , to]) => to));
  const clock = {
    from: -Math.max(...all.map((e) => e.zero)),
    to: Math.max(...all.map((e) => endOf(e) - e.zero)),
  };
  const clips = all.map((e, i): ListeningClip => {
    const marks = e.lines.flatMap(([, at, , , mark]) => (mark === undefined ? [] : [{ mark, at }]));
    const conversation: Conversation = {
      id: `${id}-${i + 1}`,
      seconds: endOf(e),
      speech: {
        source: "recording",
        complete: true,
        tracks: (["assistant", "caller"] as const).map((speaker) => ({
          speaker,
          spans: e.lines.flatMap(([who, from, to]) => (who === speaker ? [{ from, to }] : [])),
        })),
      },
      marks: marks.map(({ at }, n) => ({ kind: `${n}`, at })),
    };
    const strip = (width: number) => {
      const drawing = voiceStrip(conversation, {
        paint: PAINT,
        width,
        clock,
        zero: e.zero,
        group: e.group,
        lead: "assistant",
        axis: i === all.length - 1,
        silence: { atLeast: 4 },
        label: `${e.name}: ${marks.map(({ mark }) => mark).join(", ")}`,
        labels: {
          speakers: SPEAKERS,
          seconds: withUnit,
          silence: "silence",
          undated: "time not known",
          unmeasured: () => "some speech is missing",
          marks: Object.fromEntries(marks.map(({ mark }, n) => [n, { text: mark }])),
        },
      });
      // The part of the strip that the excerpt covers: where sound would begin and end.
      const whole = drawing.hits.find((hit) => hit.id === "conversation");
      if (!whole) throw new Error(`${e.name} lies outside the clock`);
      return {
        drawing: trusted(figureSvg(drawing)),
        from: whole.x / width,
        to: (whole.x + whole.width) / width,
      };
    };
    return {
      name: e.name,
      note: e.note,
      strip: strip(774),
      narrow: strip(294),
      paper: strip(paperWidth(PAPER)),
      zero: e.zero,
      lines: e.lines.map(([who, at, , text]) => ({ at, speaker: SPEAKERS[who], text })),
    };
  });
  return listening({ id, clips, listen: "Listen", stop: "Stop", read, print });
}
