// Seeds to a full token set for one mode. Roles are picked from the ramps, pinned colours win
// unchanged, washes follow a pinned ground, and every unpinned colour is moved in lightness until its
// contrast floors hold.

import { CONTRAST_FLOORS, type ColorRef, colorOf } from "./contrast.ts";
import {
  contrastRatio,
  type Floor,
  type Hex,
  legibleOn,
  liftToAll,
  type Oklch,
  own,
  toHex,
  toOklch,
} from "./maths.ts";
import { generateRamp, generateSeries, type HueSeed, type Ramp } from "./ramp.ts";
import { isMember, recordOf } from "./record.ts";
import {
  COLOR_ROLES,
  type ColorRole,
  type Density,
  DURATION_SCALES,
  type Duration,
  type DurationScale,
  type Elevation,
  type ElevationStyle,
  type FontFace,
  type FontRole,
  type FontWeight,
  type Mode,
  type RampSystem,
  type ShapeRole,
  SPACE_STEPS,
  type SpaceStep,
  STATUS_PARTS,
  STATUS_TONES,
  type StatusPart,
  type StatusTone,
  TEXT_ROLES,
  type TextRole,
} from "./vocabulary.ts";

/** The corner radii a theme picks, in px; `concentric` nests inner corners inside outer ones. */
export interface ShapeSeeds {
  readonly control: number;
  readonly field: number;
  readonly row: number;
  readonly card: number;
  readonly surface: number;
  readonly concentric: boolean;
}

export interface TypeSeeds {
  readonly text: FontFace;
  readonly display: FontFace;
  readonly mono: FontFace;
  /** The body size in px. */
  readonly base: number;
  /** The modular scale ratio between steps, above 1. */
  readonly ratio: number;
  readonly weights: {
    readonly body: FontWeight;
    readonly label: FontWeight;
    readonly title: FontWeight;
  };
}

export type StatusHues = Readonly<Record<Exclude<StatusTone, "neutral">, number>>;

export interface TokenSeeds {
  readonly color: {
    readonly system: RampSystem;
    readonly neutral: HueSeed;
    readonly accent: HueSeed;
    /** OKLCH hue in degrees per status tone; the neutral tone comes from the neutral ramp. */
    readonly status: StatusHues;
    /** How many series colours to generate. */
    readonly series: number;
    /** Exact colours per mode. A pin is never adjusted; contrastReport still checks it. */
    readonly pin?: Partial<Record<Mode, Partial<Record<ColorRole, Hex>>>>;
    /** Exact scrim opacity per mode, 0 to 1. Like a pin, it wins unchanged. */
    readonly scrimOpacity?: Partial<Record<Mode, number>>;
  };
  readonly type: TypeSeeds;
  readonly shape: ShapeSeeds;
  readonly space: { readonly unit: 2 | 4; readonly density: Density };
  /** The only home of elevation. */
  readonly elevation: ElevationStyle;
  readonly duration: DurationScale;
}

export type StatusColors = Readonly<Record<StatusPart, Hex>>;

export interface TextStyle {
  readonly font: FontRole;
  /** px */
  readonly size: number;
  /** px */
  readonly lineHeight: number;
  readonly weight: FontWeight;
}

/** One drop-shadow layer in px; `color` at `alpha` opacity. */
export interface ShadowLayer {
  readonly x: number;
  readonly y: number;
  readonly blur: number;
  readonly spread: number;
  readonly color: Hex;
  readonly alpha: number;
}

/** Control and row heights in px, per density. The touch-target floor is not themeable. */
export interface SizeTokens {
  readonly controlSm: number;
  readonly controlMd: number;
  readonly controlLg: number;
  readonly row: number;
}

/** The full token set of one mode: the one value both projections are generated from. */
export interface Tokens {
  readonly mode: Mode;
  readonly color: Readonly<Record<ColorRole, Hex>>;
  readonly status: Readonly<Record<StatusTone, StatusColors>>;
  readonly series: readonly Hex[];
  /** The opacity the scrim colour is drawn at. */
  readonly scrimOpacity: number;
  readonly font: Readonly<Record<FontRole, FontFace>>;
  readonly text: Readonly<Record<TextRole, TextStyle>>;
  readonly radius: Readonly<Record<ShapeRole, number>>;
  readonly concentric: boolean;
  readonly space: Readonly<Record<SpaceStep, number>>;
  readonly density: Density;
  readonly size: SizeTokens;
  readonly duration: Readonly<Record<Duration, number>>;
  readonly elevation: Readonly<Record<Elevation, readonly ShadowLayer[]>>;
}

/** Radius that reads as fully round. */
export const PILL_RADIUS = 9999;
/** The smallest nested corner. */
const NESTED_MIN = 2;

/** A concentric inner corner: the outer radius minus the inset to it, never below 2 px. */
export function nestedRadius(outer: number, inset: number): number {
  return Math.max(NESTED_MIN, outer - inset);
}

const SIZES = {
  compact: { controlSm: 28, controlMd: 32, controlLg: 40, row: 40 },
  comfortable: { controlSm: 32, controlMd: 40, controlLg: 48, row: 48 },
  spacious: { controlSm: 36, controlMd: 44, controlLg: 52, row: 56 },
} as const satisfies Record<Density, SizeTokens>;

/** Each text role: its face, its step on the modular scale (0 is the body size) and its weight. */
const TEXT = {
  caption: { font: "text", step: -2, weight: "body" },
  footnote: { font: "text", step: -1.5, weight: "body" },
  label: { font: "text", step: -1, weight: "label" },
  body: { font: "text", step: 0, weight: "body" },
  callout: { font: "text", step: -0.5, weight: "body" },
  headline: { font: "text", step: 0, weight: "title" },
  title3: { font: "display", step: 1, weight: "title" },
  title2: { font: "display", step: 1.5, weight: "title" },
  title1: { font: "display", step: 2.5, weight: "title" },
  display: { font: "display", step: 3.5, weight: "title" },
  mono: { font: "mono", step: -0.5, weight: "body" },
} as const satisfies Record<
  TextRole,
  { font: FontRole; step: number; weight: keyof TypeSeeds["weights"] }
>;

/** Line height: loose for reading sizes, tighter as size grows. */
const leading = (size: number): number =>
  Math.round(size * (size <= 18 ? 1.35 : size <= 26 ? 1.25 : 1.15));

/** Shadow layers per elevation in light mode; dark mode multiplies alpha (capped) and draws in black. */
const SHADOWS = {
  none: { flat: [], low: [], mid: [], high: [] },
  soft: {
    flat: [],
    low: [[0, 1, 3, 0, 0.1]],
    mid: [
      [0, 4, 12, 0, 0.12],
      [0, 1, 3, 0, 0.08],
    ],
    high: [
      [0, 12, 32, -4, 0.16],
      [0, 2, 6, 0, 0.08],
    ],
  },
  crisp: {
    flat: [],
    low: [
      [0, 0, 0, 1, 0.08],
      [0, 1, 2, 0, 0.1],
    ],
    mid: [
      [0, 0, 0, 1, 0.08],
      [0, 2, 6, 0, 0.14],
    ],
    high: [
      [0, 0, 0, 1, 0.1],
      [0, 8, 20, -2, 0.2],
    ],
  },
} as const satisfies Record<
  ElevationStyle,
  Record<Elevation, readonly (readonly [number, number, number, number, number])[]>
>;
const DARK_SHADOW_SCALE = 3;
const DARK_SHADOW_CAP = 0.6;

const SCRIM_OPACITY = { light: 0.32, dark: 0.56 } as const satisfies Record<Mode, number>;

/** Status fills sit near the hue's gamut cusp, clamped per mode, so they stay vivid. */
const STATUS_FILL_L = { light: [0.5, 0.8], dark: [0.68, 0.84] } as const satisfies Record<
  Mode,
  readonly [number, number]
>;
const STATUS_CHROMA = 0.15;
/** Status washes against the neutral ground; on a pinned ground they are placed by placeWash. */
const STATUS_SOFT = { light: { l: 0.955, c: 0.04 }, dark: { l: 0.27, c: 0.045 } } as const;
const STATUS_FG_L = { light: 0.47, dark: 0.8 } as const satisfies Record<Mode, number>;

/** The lightness at which a hue reaches its largest in-gamut chroma. */
function cuspLightness(hue: number): number {
  let best = 0.5;
  let bestC = -1;
  for (let l = 0.3; l <= 0.96; l += 0.01) {
    const c = toOklch(toHex({ l, c: 0.4, h: hue })).c;
    if (c > bestC) {
      bestC = c;
      best = l;
    }
  }
  return best;
}

/** White or a hue-tinted dark ink, whichever reads better on `fill`. */
function bestInk(fill: Hex): Hex {
  const ink = toHex({ l: 0.18, c: 0.02, h: toOklch(fill).h });
  return contrastRatio("#ffffff", fill) >= contrastRatio(ink, fill) ? "#ffffff" : ink;
}

/** Fill and ink that clear 4.5:1: the ink is the better of white and a dark ink; the fill moves if needed. */
function fillAndInk(fill: Hex): { fill: Hex; ink: Hex } {
  const ink = bestInk(fill);
  return { fill: legibleOn(fill, ink, 4.5), ink };
}

/**
 * Fill, ink and soft wash of a status tone, the wash as it sits on the neutral ramp's ground (placed
 * on a pinned one in resolveTokens). Its fg starts at the tone's text lightness and is lifted with
 * every other floor in resolveTokens.
 */
function statusColors(hue: number, mode: Mode): StatusColors {
  const [lo, hi] = STATUS_FILL_L[mode];
  const l = Math.min(hi, Math.max(lo, cuspLightness(hue)));
  const { fill, ink } = fillAndInk(toHex({ l, c: STATUS_CHROMA, h: hue }));
  const soft = toHex({ l: STATUS_SOFT[mode].l, c: STATUS_SOFT[mode].c, h: hue });
  const fg = toHex({ l: STATUS_FG_L[mode], c: STATUS_CHROMA * 0.9, h: hue });
  return { fg, fill, ink, soft };
}

/**
 * The least contrast a derived wash or raised ground keeps with the page ground. The ramps already
 * hold it (the closest unpinned pair measures 1.034); the floor makes it hold on any pinned ground.
 */
const SURFACE_SEPARATION = 1.03;

/** Bisection steps when placing a wash: the lightness interval shrinks below 1e-9. */
const PLACE_STEPS = 32;

/**
 * How a wash takes the colour of a pinned ground. A `neutral` wash (a raised ground, the neutral
 * status wash) is a grey of the neutral ramp and takes the ground's hue and chroma. A `hued` wash
 * (the accent and selection washes, the status washes) keeps its own hue, which is what it says, and
 * takes the ground's chroma where that is the larger.
 */
type WashKind = "neutral" | "hued";

/** Below this OKLCH chroma a wash has no hue worth keeping: a hued wash this grey counts as neutral. */
const HUE_MIN_CHROMA = 0.005;

/** The contrast a wash keeps with the page ground: what it has on `home`, never below the floor. */
const separationOf = (wash: Hex, home: Hex): number =>
  Math.max(SURFACE_SEPARATION, contrastRatio(wash, home));

/**
 * The chroma and hue of `wash` on `ground`. A ground no more colourful than the neutral ramp's own
 * ground (`home`), a pure grey among them, leaves the wash as picked.
 */
function washTint(wash: Oklch, home: Hex, ground: Oklch, kind: WashKind): { c: number; h: number } {
  if (ground.c <= toOklch(home).c) return wash;
  if (kind === "hued" && wash.c >= HUE_MIN_CHROMA)
    return { c: Math.max(wash.c, ground.c), h: wash.h };
  return { c: ground.c, h: ground.h };
}

/**
 * `wash`, picked to sit off `home`, placed on `ground` instead: as far from it in contrast as it sat
 * from `home` (see separationOf), in the chroma and hue `washTint` gives it (an out-of-gamut result loses chroma; its
 * lightness is solved on the colour it becomes, so the contrast holds). It stays on its side of the
 * ground, lighter or darker, unless that side is clamped at white or black before the separation is
 * reached; then it goes to the other side. A constant lightness offset would vanish near black and at
 * the clamp, so the contrast ratio is kept instead. Unchanged when `ground` is `home`.
 */
function placeWash(wash: Hex, home: Hex, ground: Hex, kind: WashKind): Hex {
  if (ground === home) return wash;
  const picked = toOklch(wash);
  const on = toOklch(ground);
  const { c, h } = washTint(picked, home, on, kind);
  const target = separationOf(wash, home);
  const at = (next: number): Hex => toHex({ l: next, c, h });
  const lighter = picked.l >= toOklch(home).l;
  for (const up of [lighter, !lighter]) {
    const end = up ? 1 : 0;
    if (contrastRatio(at(end), ground) < target) continue;
    // The smallest move towards `end` that reaches the target: `near` misses, `far` reaches.
    let near = on.l;
    let far = end;
    for (let i = 0; i < PLACE_STEPS; i++) {
      const mid = (near + far) / 2;
      if (contrastRatio(at(mid), ground) >= target) far = mid;
      else near = mid;
    }
    return at(far);
  }
  return contrastRatio(at(1), ground) >= contrastRatio(at(0), ground) ? at(1) : at(0);
}

/** The derived grounds that sit just off the page ground and move with a pinned one. */
const WASH_ROLES = [
  "bg-raised",
  "bg-elevated",
  "bg-inset",
  "accent-soft",
  "selection",
] as const satisfies readonly ColorRole[];

/** The kind of each wash role: the raised grounds are neutral, the accent washes hued. */
const WASH_ROLE_KINDS = {
  "bg-raised": "neutral",
  "bg-elevated": "neutral",
  "bg-inset": "neutral",
  "accent-soft": "hued",
  selection: "hued",
} as const satisfies Record<(typeof WASH_ROLES)[number], WashKind>;

/** Step `n` (1 to 12) of a ramp. */
const step = (r: Ramp, n: number): Hex => r[n - 1] ?? r[0];

function pickRoles(n: Ramp, a: Ramp, mode: Mode): Record<ColorRole, Hex> {
  const light = mode === "light";
  return {
    bg: step(n, 2),
    "bg-raised": light ? step(n, 1) : step(n, 3),
    "bg-elevated": light ? step(n, 1) : step(n, 4),
    "bg-inset": light ? step(n, 3) : step(n, 1),
    fg: step(n, 12),
    "fg-muted": step(n, 11),
    "fg-subtle": step(n, 9),
    line: step(n, 6),
    "line-strong": step(n, 8),
    accent: step(a, 11),
    "accent-fill": step(a, 9),
    "accent-ink": bestInk(step(a, 9)),
    "accent-soft": step(a, 3),
    focus: step(a, 9),
    scrim: "#000000",
    selection: step(a, 4),
  };
}

/** Resolves seeds into the full token set of one mode. Pure and deterministic. */
export function resolveTokens(seeds: TokenSeeds, mode: Mode): Tokens {
  const c = seeds.color;
  const neutral = generateRamp(c.system, c.neutral, mode);
  const accent = generateRamp(c.system, c.accent, mode);
  const pins: Partial<Record<ColorRole, Hex>> = {};
  for (const [role, hex] of Object.entries(c.pin?.[mode] ?? {}))
    if (isMember(COLOR_ROLES, role) && hex !== undefined) pins[role] = own(hex);
  const pinned = (role: ColorRole): boolean => pins[role] !== undefined;
  const color: Record<ColorRole, Hex> = { ...pickRoles(neutral, accent, mode), ...pins };

  // The accent fill and its ink: move the fill unless pinned, else the ink.
  if (!pinned("accent-ink") && !pinned("accent-fill")) {
    const pair = fillAndInk(color["accent-fill"]);
    color["accent-fill"] = pair.fill;
    color["accent-ink"] = pair.ink;
  } else if (!pinned("accent-ink")) {
    color["accent-ink"] = legibleOn(bestInk(color["accent-fill"]), color["accent-fill"], 4.5);
  } else if (!pinned("accent-fill")) {
    color["accent-fill"] = legibleOn(color["accent-fill"], color["accent-ink"], 4.5);
  }
  // The focus ring is the accent fill, pinned or moved, unless focus is pinned itself.
  if (!pinned("focus")) color.focus = color["accent-fill"];

  // Washes and raised grounds sit just off the page ground: when the ground is pinned away from the
  // neutral ramp's, every unpinned one is placed on it as far off it as it sat off the ramp's ground,
  // so it stays visible and text can clear both the ground and the wash, and takes on the ground's
  // tint (see washTint), so a raised ground on a tinted page is not grey.
  // Each one's separation from the ground, its contrast with the neutral ramp's ground and at least
  // SURFACE_SEPARATION, is recorded: no later move takes it closer than that.
  const bg = color.bg;
  const home = step(neutral, 2);
  const separation = new Map<ColorRef, number>();
  const place = (ref: ColorRef, wash: Hex, kind: WashKind): Hex => {
    separation.set(ref, separationOf(wash, home));
    return placeWash(wash, home, bg, kind);
  };
  for (const role of WASH_ROLES)
    if (!pinned(role)) color[role] = place(role, color[role], WASH_ROLE_KINDS[role]);
  const status: Record<StatusTone, StatusColors> = {
    neutral: { fg: step(neutral, 11), ...fillAndInk(step(neutral, 9)), soft: step(neutral, 3) },
    success: statusColors(c.status.success, mode),
    warning: statusColors(c.status.warning, mode),
    danger: statusColors(c.status.danger, mode),
    info: statusColors(c.status.info, mode),
  };
  for (const tone of STATUS_TONES)
    status[tone] = {
      ...status[tone],
      soft: place(`${tone}.soft`, status[tone].soft, tone === "neutral" ? "neutral" : "hued"),
    };

  const lookup = { color, status };
  const set = (ref: ColorRef, hex: Hex): void => {
    if (isMember(COLOR_ROLES, ref)) {
      color[ref] = hex;
      return;
    }
    const [tone = "", part = ""] = ref.split(".");
    if (isMember(STATUS_TONES, tone) && isMember(STATUS_PARTS, part))
      status[tone] = { ...status[tone], [part]: hex };
  };
  /** A derived ground that may move away from its text: a status wash, or an unpinned wash role. */
  const isWash = (ref: ColorRef): boolean =>
    ref.endsWith(".soft") || (isMember(WASH_ROLES, ref) && !pinned(ref));

  // Every unpinned foreground of the floor table is moved once, by the smallest lightness step at
  // which all of its floors hold together. A pin and accent-ink (fitted with its fill above) stay.
  const floorsOf = new Map<ColorRef, { ground: Hex; min: number; wash: boolean }[]>();
  for (const floor of CONTRAST_FLOORS) {
    const list = floorsOf.get(floor.fg) ?? [];
    list.push({ ground: colorOf(lookup, floor.bg), min: floor.min, wash: isWash(floor.bg) });
    floorsOf.set(floor.fg, list);
  }
  for (const [ref, floors] of floorsOf) {
    if (isMember(COLOR_ROLES, ref) && (pinned(ref) || ref === "accent-ink")) continue;
    const start = colorOf(lookup, ref);
    const both = liftToAll(start, floors);
    const held = floors.every((f) => contrastRatio(both, f.ground) >= f.min);
    // A pinned mid-tone ground can leave no colour that clears it and its washes at once: then the
    // text holds the ground, and the washes, derived and unpinned, move away from the text below.
    set(
      ref,
      held
        ? both
        : liftToAll(
            start,
            floors.filter((f) => !f.wash),
          ),
    );
  }
  // Each unpinned wash, moved once by the smallest step at which all the text set on it clears it
  // while it keeps its separation from the ground. Where no lightness does both (text on both sides
  // of a mid-tone ground), the wash keeps its separation and stays where it was placed; the text
  // floor it misses is in contrastReport.
  const textOn = new Map<ColorRef, Floor[]>();
  for (const floor of CONTRAST_FLOORS) {
    if (!isWash(floor.bg)) continue;
    const list = textOn.get(floor.bg) ?? [];
    list.push({ ground: colorOf(lookup, floor.fg), min: floor.min });
    textOn.set(floor.bg, list);
  }
  for (const [ref, text] of textOn) {
    const start = colorOf(lookup, ref);
    const floors = [...text, { ground: bg, min: separation.get(ref) ?? SURFACE_SEPARATION }];
    const moved = liftToAll(start, floors);
    set(ref, floors.every((f) => contrastRatio(moved, f.ground) >= f.min) ? moved : start);
  }

  const series = generateSeries(c.series, mode).map((hex) => legibleOn(hex, bg, 3));

  const t = seeds.type;
  const text = recordOf(TEXT_ROLES, (role): TextStyle => {
    const spec = TEXT[role];
    const size = Math.round(t.base * t.ratio ** spec.step);
    return { font: spec.font, size, lineHeight: leading(size), weight: t.weights[spec.weight] };
  });

  const s = seeds.shape;
  const radius: Record<ShapeRole, number> = {
    inline: Math.max(NESTED_MIN, Math.round(Math.min(s.row, s.card) / 4)),
    control: s.control,
    field: s.field,
    row: s.row,
    card: s.card,
    surface: s.surface,
    pill: PILL_RADIUS,
  };

  const space = recordOf(SPACE_STEPS, (n) => n * seeds.space.unit);

  const ink: Hex = mode === "light" ? step(neutral, 12) : "#000000";
  const layers = SHADOWS[seeds.elevation];
  const toLayers = (rows: readonly (readonly [number, number, number, number, number])[]) =>
    rows.map(
      ([x, y, blur, spread, alpha]): ShadowLayer => ({
        x,
        y,
        blur,
        spread,
        color: ink,
        alpha: mode === "light" ? alpha : Math.min(DARK_SHADOW_CAP, alpha * DARK_SHADOW_SCALE),
      }),
    );

  return {
    mode,
    color,
    status,
    series,
    scrimOpacity: c.scrimOpacity?.[mode] ?? SCRIM_OPACITY[mode],
    font: { text: t.text, display: t.display, mono: t.mono },
    text,
    radius,
    concentric: s.concentric,
    space,
    density: seeds.space.density,
    size: SIZES[seeds.space.density],
    duration: DURATION_SCALES[seeds.duration],
    elevation: {
      flat: toLayers(layers.flat),
      low: toLayers(layers.low),
      mid: toLayers(layers.mid),
      high: toLayers(layers.high),
    },
  };
}
