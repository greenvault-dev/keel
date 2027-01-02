// Whether a paint can be read: contrast against the ground and the distance between colours.
import {
  contrastRatio,
  deltaEOk,
  type Hex,
  MARK_CONTRAST,
  parseHex,
  SERIES_DISTANCE,
} from "@keel-kit/tokens";
import type { FigurePaint, Ink } from "./paint.ts";

/** WCAG's floor for small text. */
const TEXT_CONTRAST = 4.5;

export interface PaintIssue {
  /** `contrast`: a colour is hard to see on what it is drawn on. `distance`: two colours look alike. */
  readonly kind: "contrast" | "distance";
  /** The two places in the paint, such as `series[1]` and `ground`. */
  readonly between: readonly [string, string];
  readonly value: number;
  readonly floor: number;
}

export interface PaintReport {
  readonly issues: readonly PaintIssue[];
  /** Places that hold a CSS variable or no `#rrggbb` colour. Check the values behind them instead. */
  readonly unchecked: readonly string[];
}

/**
 * Measures the fixed colours of a paint. Text needs a contrast of 4.5, marks need 3, and the series and the
 * status colours each need a distance of 8 from one another.
 */
export function checkPaint(paint: FigurePaint): PaintReport {
  const places: Readonly<Record<string, Ink>> = {
    ground: paint.ground,
    text: paint.text,
    muted: paint.muted,
    line: paint.line,
    quiet: paint.quiet,
    ...Object.fromEntries(paint.series.map((ink, i) => [`series[${i}]`, ink])),
    ...Object.fromEntries(Object.entries(paint.tone).map(([k, ink]) => [`tone.${k}`, ink])),
  };
  const colours = new Map<string, Hex>();
  const unchecked: string[] = [];
  for (const [place, ink] of Object.entries(places)) {
    const hex = parseHex(ink);
    if (hex === null) unchecked.push(place);
    else colours.set(place, hex);
  }
  const issues: PaintIssue[] = [];
  const need = (
    kind: PaintIssue["kind"],
    a: string,
    b: string,
    floor: number,
    measure: (x: Hex, y: Hex) => number,
  ): void => {
    const x = colours.get(a);
    const y = colours.get(b);
    if (x === undefined || y === undefined) return;
    const value = measure(x, y);
    if (value < floor) issues.push({ kind, between: [a, b], value, floor });
  };
  const series = paint.series.map((_, i) => `series[${i}]`);
  const tones = Object.keys(paint.tone).map((k) => `tone.${k}`);
  need("contrast", "text", "ground", TEXT_CONTRAST, contrastRatio);
  need("contrast", "text", "quiet", TEXT_CONTRAST, contrastRatio);
  need("contrast", "muted", "ground", TEXT_CONTRAST, contrastRatio);
  for (const mark of [...series, ...tones])
    need("contrast", mark, "ground", MARK_CONTRAST, contrastRatio);
  for (const group of [series, tones])
    group.forEach((a, i) => {
      for (const b of group.slice(i + 1)) need("distance", a, b, SERIES_DISTANCE, deltaEOk);
    });
  return { issues, unchecked };
}
