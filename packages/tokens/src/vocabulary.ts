// The closed token vocabulary every theme fills. Each set is an `as const` array with a derived union;
// tables over a set are `satisfies Record<…>`, so a missing entry fails the typecheck.

export const MODES = ["light", "dark"] as const;
export type Mode = (typeof MODES)[number];

export const COLOR_ROLES = [
  "bg",
  "bg-raised",
  "bg-elevated",
  "bg-inset",
  "fg",
  "fg-muted",
  "fg-subtle",
  "line",
  "line-strong",
  "accent",
  "accent-fill",
  "accent-ink",
  "accent-soft",
  "focus",
  "scrim",
  "selection",
] as const;
export type ColorRole = (typeof COLOR_ROLES)[number];

export const STATUS_TONES = ["neutral", "success", "warning", "danger", "info"] as const;
export type StatusTone = (typeof STATUS_TONES)[number];

/** The colours of one status tone: text and marks on the page, a solid fill, text on that fill, a wash. */
export const STATUS_PARTS = ["fg", "fill", "ink", "soft"] as const;
export type StatusPart = (typeof STATUS_PARTS)[number];

export const SHAPE_ROLES = [
  "inline",
  "control",
  "field",
  "row",
  "card",
  "surface",
  "pill",
] as const;
export type ShapeRole = (typeof SHAPE_ROLES)[number];

export const TEXT_ROLES = [
  "caption",
  "footnote",
  "label",
  "body",
  "callout",
  "headline",
  "title3",
  "title2",
  "title1",
  "display",
  "mono",
] as const;
export type TextRole = (typeof TEXT_ROLES)[number];

/** The three faces a theme names; each text role reads one of them. */
export const FONT_ROLES = ["text", "display", "mono"] as const;
export type FontRole = (typeof FONT_ROLES)[number];

export const FONT_WEIGHTS = [100, 200, 300, 400, 500, 600, 700, 800, 900] as const;
export type FontWeight = (typeof FONT_WEIGHTS)[number];

/** Multiples of the space unit (2 or 4 px). */
export const SPACE_STEPS = [0, 1, 2, 3, 4, 5, 6, 8, 10, 12, 16] as const;
export type SpaceStep = (typeof SPACE_STEPS)[number];

export const DURATIONS = ["instant", "fast", "base", "slow"] as const;
export type Duration = (typeof DURATIONS)[number];

export const DURATION_SCALE_NAMES = ["brisk", "standard", "calm"] as const;
export type DurationScale = (typeof DURATION_SCALE_NAMES)[number];

/** Milliseconds per duration, per scale. */
export const DURATION_SCALES: Readonly<Record<DurationScale, Readonly<Record<Duration, number>>>> =
  {
    brisk: { instant: 0, fast: 100, base: 160, slow: 240 },
    standard: { instant: 0, fast: 150, base: 220, slow: 320 },
    calm: { instant: 0, fast: 200, base: 300, slow: 450 },
  };

export const ELEVATIONS = ["flat", "low", "mid", "high"] as const;
export type Elevation = (typeof ELEVATIONS)[number];

/** How a theme draws elevation: no shadows, soft blurred shadows, or crisp hairline shadows. */
export const ELEVATION_STYLES = ["none", "soft", "crisp"] as const;
export type ElevationStyle = (typeof ELEVATION_STYLES)[number];

export const DENSITIES = ["compact", "comfortable", "spacious"] as const;
export type Density = (typeof DENSITIES)[number];

export const MATERIALS = ["solid", "hairline", "frost"] as const;
export type Material = (typeof MATERIALS)[number];

export const MATERIAL_SURFACES = [
  "bar",
  "sheet",
  "popover",
  "peek",
  "menu",
  "drawer",
  "notice",
  "card",
  "toolbar",
] as const;
export type MaterialSurface = (typeof MATERIAL_SURFACES)[number];

export const RAMP_SYSTEMS = ["oklch", "cubehelix"] as const;
export type RampSystem = (typeof RAMP_SYSTEMS)[number];

/** A font a theme names. The file itself loads elsewhere; `native` is the family name on a phone. */
export interface FontFace {
  readonly family: string;
  readonly fallback: readonly string[];
  readonly native?: string;
}

// The closed sets are frozen, so no importer can change a vocabulary every theme and component shares.
for (const set of [
  MODES,
  COLOR_ROLES,
  STATUS_TONES,
  STATUS_PARTS,
  SHAPE_ROLES,
  TEXT_ROLES,
  FONT_ROLES,
  FONT_WEIGHTS,
  SPACE_STEPS,
  DURATIONS,
  DURATION_SCALE_NAMES,
  ELEVATIONS,
  ELEVATION_STYLES,
  DENSITIES,
  MATERIALS,
  MATERIAL_SURFACES,
  RAMP_SYSTEMS,
])
  Object.freeze(set);
