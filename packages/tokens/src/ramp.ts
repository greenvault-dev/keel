// Ramp and series generators: 12-step ramps from a hue seed in two systems (OKLCH and cubehelix), and
// categorical series spaced apart in OKLab.
import { InvariantError } from "@keel-kit/result/invariant";
import { deltaEOk, type Hex, toHex, toOklch } from "./maths.ts";
import { oklchOfRgb } from "./oklab.ts";
import type { Mode, RampSystem } from "./vocabulary.ts";

/** A seed colour: OKLCH hue in degrees and peak OKLCH chroma (0 gives a grey ramp). */
export interface HueSeed {
  readonly hue: number;
  readonly chroma: number;
}

/**
 * Twelve steps. Step 1 is the page ground; 2 to 5 are raised grounds and washes; 6 to 8 are lines;
 * 9 is the solid fill and 10 its hover; 11 is low-contrast text and 12 high-contrast text.
 */
export type Ramp = readonly [Hex, Hex, Hex, Hex, Hex, Hex, Hex, Hex, Hex, Hex, Hex, Hex];

/** Target OKLCH lightness per step. Dark grounds start near 0.17, never black. */
const LIGHTNESS = {
  light: [0.992, 0.978, 0.955, 0.93, 0.905, 0.875, 0.835, 0.775, 0.56, 0.51, 0.47, 0.26],
  dark: [0.175, 0.205, 0.245, 0.28, 0.315, 0.36, 0.425, 0.515, 0.72, 0.77, 0.82, 0.95],
} as const satisfies Record<Mode, readonly number[]>;

/** OKLCH chroma per step as a fraction of the peak: pastel grounds, full chroma at the solids. */
const CHROMA = {
  light: [0.07, 0.14, 0.3, 0.44, 0.58, 0.72, 0.86, 0.97, 1, 1, 0.92, 0.5],
  dark: [0.12, 0.2, 0.34, 0.46, 0.58, 0.7, 0.82, 0.94, 1, 0.95, 0.8, 0.3],
} as const satisfies Record<Mode, readonly number[]>;

/** The 12 steps, each from its lightness and 0-based index. */
function rampOf(mode: Mode, at: (l: number, i: number) => Hex): Ramp {
  const ls = LIGHTNESS[mode];
  return [
    at(ls[0], 0),
    at(ls[1], 1),
    at(ls[2], 2),
    at(ls[3], 3),
    at(ls[4], 4),
    at(ls[5], 5),
    at(ls[6], 6),
    at(ls[7], 7),
    at(ls[8], 8),
    at(ls[9], 9),
    at(ls[10], 10),
    at(ls[11], 11),
  ];
}

function checkSeed(seed: HueSeed): void {
  if (!Number.isFinite(seed.hue) || !Number.isFinite(seed.chroma) || seed.chroma < 0)
    throw new InvariantError(`invalid hue seed ${JSON.stringify(seed)}`);
}

// Green's cubehelix (2011), the curve of d3's interpolateCubehelixLong.
const A = -0.14861;
const B = 1.78277;
const C = -0.29227;
const D = -0.90649;
const E = 1.97294;

/** A cubehelix curve: start colour (0 to 3), rotations, saturation and intensity gamma. */
export interface CubehelixCurve {
  readonly start: number;
  readonly rotations: number;
  readonly saturation: number;
  readonly gamma: number;
}

/** An sRGB triple (0 to 1, may overshoot) as hex; an overshoot keeps lightness and hue, losing chroma. */
function rgbHex(r: number, g: number, b: number): Hex {
  const { l, c, h } = oklchOfRgb(r, g, b);
  return toHex({ l, c, h });
}

/** The colour at `t` (0 black to 1 white) along a cubehelix curve. */
export function cubehelixAt(curve: CubehelixCurve, t: number): Hex {
  const x = Math.min(1, Math.max(0, t));
  const level = x ** curve.gamma;
  const phi = 2 * Math.PI * (curve.start / 3 + 1 + curve.rotations * x);
  const amp = (curve.saturation * level * (1 - level)) / 2;
  const cos = Math.cos(phi);
  const sin = Math.sin(phi);
  return rgbHex(
    level + amp * (A * cos + B * sin),
    level + amp * (C * cos + D * sin),
    level + amp * E * cos,
  );
}

/**
 * The colour on the helix at a target OKLCH lightness. Lightness rises with t along a gamma-1 helix,
 * so a bisection on t lands on the target; chroma and hue are whatever the helix has there.
 */
function helixAtLightness(curve: CubehelixCurve, target: number): Hex {
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if (toOklch(cubehelixAt(curve, mid)).l < target) lo = mid;
    else hi = mid;
  }
  const below = cubehelixAt(curve, lo);
  const above = cubehelixAt(curve, hi);
  return Math.abs(toOklch(below).l - target) <= Math.abs(toOklch(above).l - target) ? below : above;
}

const hueGap = (a: number, b: number): number => {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
};

/** A small rotation across the ramp: the hue drifts a little from ground to text, as cubehelix does. */
const ROTATIONS = 0.15;

/** The helix whose middle has the seed's hue and chroma. */
function seedCurve(seed: HueSeed): CubehelixCurve {
  const mid = 0.5;
  const at = (start: number, saturation: number): Hex =>
    cubehelixAt({ start, rotations: ROTATIONS, saturation, gamma: 1 }, mid);
  let start = 0;
  let gap = Number.POSITIVE_INFINITY;
  for (let i = 0; i < 300; i++) {
    const s = i / 100;
    const g = hueGap(toOklch(at(s, 0.6)).h, seed.hue);
    if (g < gap) {
      gap = g;
      start = s;
    }
  }
  let lo = 0;
  let hi = 4;
  for (let i = 0; i < 30; i++) {
    const m = (lo + hi) / 2;
    if (toOklch(at(start, m)).c < seed.chroma) lo = m;
    else hi = m;
  }
  return { start, rotations: ROTATIONS, saturation: lo, gamma: 1 };
}

/**
 * Twelve steps from one seed: a fixed lightness curve per mode (both systems land on it), chroma
 * peaking at the solids in OKLCH and following the helix in cubehelix.
 */
export function generateRamp(system: RampSystem, seed: HueSeed, mode: Mode): Ramp {
  checkSeed(seed);
  if (system === "oklch") {
    const cs = CHROMA[mode];
    return rampOf(mode, (l, i) => toHex({ l, c: seed.chroma * (cs[i] ?? 1), h: seed.hue }));
  }
  if (seed.chroma === 0) return rampOf(mode, (l) => toHex({ l, c: 0, h: 0 }));
  const curve = seedCurve(seed);
  return rampOf(mode, (l) => helixAtLightness(curve, l));
}

/** Series hues step by the golden angle, so neighbours differ most and any prefix is well spread. */
const SERIES_HUE0 = 30;
const SERIES_STEP = 137.508;
const SERIES_CHROMA = 0.13;
export const SERIES_DISTANCE = 8;

/** Lightness of a series colour per mode: at least 3:1 on the mode's grounds. */
const SERIES_L = { light: 0.56, dark: 0.74 } as const satisfies Record<Mode, number>;
const SERIES_WOBBLE = {
  light: [0, -0.07, 0.05, -0.14],
  dark: [0, 0.07, -0.07, 0.12],
} as const satisfies Record<Mode, readonly number[]>;

/** Further candidates, tried only when no lightness wobble reaches the distance: hue offsets, then less chroma. */
const SERIES_HUE_NUDGE = [0, 12, -12, 24, -24, 36, -36] as const;
const SERIES_CHROMA_STEP = [1, 0.8, 1.25] as const;

/**
 * `count` categorical colours. Each pair is at least `minDistance` apart (deltaEOk, default 8) when the
 * gamut allows; past that, each new colour is the candidate farthest from the ones before it. A colour
 * depends only on the ones before it, so any prefix is the series of that length.
 */
export function generateSeries(
  count: number,
  mode: Mode,
  minDistance: number = SERIES_DISTANCE,
): readonly Hex[] {
  if (!Number.isInteger(count) || count < 0)
    throw new InvariantError(`series count must be a whole number >= 0, got ${count}`);
  const out: Hex[] = [];
  for (let i = 0; i < count; i++) {
    const hue = (SERIES_HUE0 + SERIES_STEP * i) % 360;
    const chroma = SERIES_CHROMA * (i % 2 === 0 ? 1 : 0.9);
    let best: { hex: Hex; d: number } | undefined;
    search: for (const scale of SERIES_CHROMA_STEP)
      for (const nudge of SERIES_HUE_NUDGE)
        for (const wobble of SERIES_WOBBLE[mode]) {
          const hex = toHex({ l: SERIES_L[mode] + wobble, c: chroma * scale, h: hue + nudge });
          const d = Math.min(Number.POSITIVE_INFINITY, ...out.map((o) => deltaEOk(o, hex)));
          if (best === undefined || d > best.d) best = { hex, d };
          if (d >= minDistance) break search;
        }
    if (best !== undefined) out.push(best.hex);
  }
  return out;
}
