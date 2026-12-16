import { InvariantError } from "@keel-kit/result/invariant";
import { contrastRatio, deltaEOk, type Hex, legibleOn, parseHex, toHex, toOklch } from "./maths.ts";
import { generateSeries, SERIES_DISTANCE } from "./ramp.ts";
import type { TokenSeeds } from "./resolve.ts";
import type { Mode } from "./vocabulary.ts";

export const ACCENTS = ["muted", "original", "vivid"] as const;
export const GROUNDS = ["neutral", "tinted", "warm"] as const;
export const CHART_SCHEMES = ["related", "split", "spaced"] as const;
export type ChartScheme = (typeof CHART_SCHEMES)[number];
export interface PaletteSeed {
  readonly seed: Hex;
  readonly accent: (typeof ACCENTS)[number];
  readonly ground: (typeof GROUNDS)[number];
}
type Colors = TokenSeeds["color"];

/** Accept short or full hex at authoring boundaries. Stored colours stay canonical. */
export function parsePaletteSeed(raw: string): Hex | null {
  const digits = raw.trim().replace(/^#/u, "");
  const full = digits.length === 3 ? digits.replace(/./gu, (digit) => digit + digit) : digits;
  return parseHex("#" + full);
}

/** Build a quiet pair of grounds. Text and chart marks have separate contrast rules. */
export function paletteSeeds(base: Colors, { seed, accent, ground }: PaletteSeed): Colors {
  const source = toOklch(seed),
    grey = source.c < 0.007,
    hue = grey ? 0 : source.h;
  const chroma = grey
    ? 0
    : {
        muted: Math.min(0.075, source.c * 0.58),
        original: source.c,
        vivid: Math.min(0.25, Math.max(0.15, source.c * 1.35)),
      }[accent];
  const h = ground === "warm" ? 72 : hue;
  const tint = { neutral: 0, tinted: grey ? 0 : 0.023, warm: 0.022 }[ground];
  function pins(mode: Mode) {
    const dark = mode === "dark";
    const bg = toHex({ h, c: tint * (dark ? 0.72 : 0.58), l: dark ? 0.205 : 0.969 });
    const card = toHex({ h, c: tint * 0.25, l: dark ? 0.249 : 0.995 });
    const surfaces = { bg, "bg-raised": card };
    if (accent !== "original") return surfaces;
    const fill = legibleOn(seed, dark ? card : bg, MARK_CONTRAST);
    const ink: Hex = contrastRatio(fill, "#ffffff") >= 4.5 ? "#ffffff" : "#000000";
    return { ...surfaces, "accent-fill": fill, "accent-ink": ink };
  }
  return {
    ...base,
    system: "oklch",
    neutral: { hue: h, chroma: tint },
    accent: { hue, chroma },
    pin: { light: pins("light"), dark: pins("dark") },
  };
}

export const CHART_MARKS = [
  { marker: "circle", dash: [] },
  { marker: "square", dash: [7, 4] },
  { marker: "triangle", dash: [2, 5] },
] as const;
export type ChartLines = readonly [Hex, Hex, Hex];
export { SERIES_DISTANCE } from "./ramp.ts";

for (const values of [ACCENTS, GROUNDS, CHART_SCHEMES, CHART_MARKS]) Object.freeze(values);
for (const mark of CHART_MARKS) {
  Object.freeze(mark.dash);
  Object.freeze(mark);
}
export const MARK_CONTRAST = 3;
export function chartDistance([a, b, c]: ChartLines): number {
  return Math.min(deltaEOk(a, b), deltaEOk(b, c), deltaEOk(a, c));
}

/** A three-line chart over a known surface. Widen hue and vary lightness only as needed. */
export function chartLines(scheme: ChartScheme, hue: number, mode: Mode, ground: Hex): ChartLines {
  const [second, third] = scheme === "related" ? ([-40, 40] as const) : ([150, 210] as const);
  let best: ChartLines | undefined,
    loss = Infinity;
  const target = scheme === "related" ? SERIES_DISTANCE : 10;
  if (scheme !== "spaced")
    for (const widening of [0, 6, 12, 20]) {
      for (const strength of [1, 0.92, 1.12]) {
        for (const offset of [0, 0.03, 0.06, 0.09, 0.12]) {
          const pick = (step: number, dir: number) =>
            legibleOn(
              toHex({
                h: (hue + step + Math.sign(step) * widening + 360) % 360,
                l: (mode === "dark" ? 0.765 : 0.515) + dir * offset,
                c: (scheme === "related" ? 0.112 : 0.122) * strength,
              }),
              ground,
              MARK_CONTRAST,
            );
          const lines: ChartLines = [pick(0, 0), pick(second, 1), pick(third, -1)];
          const gap = chartDistance(lines);
          const score =
            Math.max(target - gap, 0) * 100 +
            widening / 10 +
            Math.abs(1 - strength) * 5 +
            offset * 9;
          if (
            score < loss &&
            gap >= SERIES_DISTANCE &&
            lines.every((c) => contrastRatio(c, ground) >= MARK_CONTRAST)
          ) {
            best = lines;
            loss = score;
            if (!loss) return best;
          }
        }
      }
    }
  return best ?? spacedChartLines(mode, ground);
}

/** Prefer the local series when it has three usable marks, even inside another theme. */
export function spacedChartLines(mode: Mode, ground: Hex, series: readonly Hex[] = []): ChartLines {
  const [first, second, third] = series;
  if (first && second && third) {
    const lines: ChartLines = [first, second, third];
    if (
      chartDistance(lines) >= SERIES_DISTANCE &&
      lines.every((c) => contrastRatio(c, ground) >= MARK_CONTRAST)
    )
      return lines;
  }
  // On a custom mid-tone ground the nearest legible colours can converge near white.
  // Try the opposite lightness curve before accepting any adjusted triple.
  for (const curve of [mode, mode === "dark" ? "light" : "dark"] as const) {
    const [a, b, c] = generateSeries(CHART_MARKS.length, curve).map((x) =>
      legibleOn(x, ground, MARK_CONTRAST),
    );
    if (a && b && c && chartDistance([a, b, c]) >= SERIES_DISTANCE) return [a, b, c];
  }
  throw new InvariantError("Cannot separate chart colours on " + ground);
}
