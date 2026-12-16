import {
  type ChartScheme,
  chartLines,
  type Density,
  type DurationScale,
  type PaletteSeed,
  paletteSeeds,
  resolveTokens,
  type ShapeSeeds,
} from "@keel-kit/tokens";
import { paper } from "./fixtures.ts";
import { defineTheme, type Theme, type ThemeChart, type ThemeDocument } from "./index.ts";

export const PRESET_IDS = ["sea-glass", "clay", "paper"] as const;
export type PresetId = (typeof PRESET_IDS)[number];
export const THEME_SECTIONS = [
  "colours",
  "shape",
  "typography",
  "layout",
  "surfaces",
  "motion",
] as const;
export type ThemeSection = (typeof THEME_SECTIONS)[number];
export const CORNERS = ["crisp", "soft", "round"] as const;
export type Corners = (typeof CORNERS)[number];
for (const values of [PRESET_IDS, THEME_SECTIONS, CORNERS]) Object.freeze(values);

/** Profiles are design choices. Derive outer radii from the same two insets. */
export function cornerProfile(profile: Corners): ShapeSeeds {
  const control = { crisp: 4, soft: 10, round: 16 }[profile],
    card = control + 16;
  return { control, field: control, row: control, card, surface: card + 8, concentric: true };
}

export function themeChart(doc: ThemeDocument, scheme: ChartScheme): ThemeChart {
  const { accent } = doc.tokens.color;
  const hue = accent.chroma === 0 ? 225 : accent.hue;
  const lines = (mode: "light" | "dark") =>
    chartLines(scheme, hue, mode, resolveTokens(doc.tokens, mode).color["bg-raised"]);
  return { scheme, light: lines("light"), dark: lines("dark") };
}

/** Generate only the colour section, retaining custom type, layout and materials. */
export function colourTheme(
  doc: ThemeDocument,
  options: PaletteSeed,
  scheme: ChartScheme = doc.chart?.scheme ?? "split",
): ThemeDocument {
  const next = {
    ...doc,
    tokens: { ...doc.tokens, color: paletteSeeds(doc.tokens.color, options) },
  };
  return { ...next, chart: themeChart(next, scheme) };
}
interface Preset {
  label: string;
  neutral: number;
  hue: number;
  chroma: number;
  corners: Corners;
  phone: Density;
  desktop: Density;
  pace: DurationScale;
  separator: ThemeDocument["recipes"]["row"]["separator"];
}
const profiles: Record<PresetId, Preset> = {
  "sea-glass": {
    label: "Sea glass",
    neutral: 190,
    hue: 185,
    chroma: 0.104,
    corners: "soft",
    phone: "comfortable",
    desktop: "compact",
    pace: "standard",
    separator: "text",
  },
  clay: {
    label: "Clay",
    neutral: 65,
    hue: 35,
    chroma: 0.133,
    corners: "round",
    phone: "spacious",
    desktop: "comfortable",
    pace: "calm",
    separator: "none",
  },
  paper: {
    label: "Paper",
    neutral: 250,
    hue: 255,
    chroma: 0.16,
    corners: "crisp",
    phone: "compact",
    desktop: "compact",
    pace: "brisk",
    separator: "gutter",
  },
};
export const SERIF_FACE = { family: "Georgia", fallback: ["serif"] } as const;
const built = new Map<PresetId, Theme>();
export function themePreset(id: PresetId): Theme {
  const previous = built.get(id);
  if (previous) return previous;
  const p = profiles[id],
    t = paper.tokens;
  const material = id === "sea-glass" ? "frost" : "solid";
  const doc: ThemeDocument = {
    ...paper,
    id: id === "paper" ? "studio-paper" : id,
    label: p.label,
    tokens: {
      ...t,
      color: {
        ...t.color,
        neutral: { ...t.color.neutral, hue: p.neutral },
        accent: { hue: p.hue, chroma: p.chroma },
      },
      shape: cornerProfile(p.corners),
      type: {
        ...t.type,
        display: id === "sea-glass" ? SERIF_FACE : t.type.text,
        ratio: id === "paper" ? 1.12 : 1.2,
      },
      space: { ...t.space, density: p.phone },
      elevation: id === "paper" ? "crisp" : "soft",
      duration: p.pace,
    },
    form: { phone: { density: p.phone }, desktop: { density: p.desktop, textSize: 16 } },
    material: {
      surfaces: { ...paper.material.surfaces, bar: material, sheet: material, popover: material },
      frost: { opacity: 0.8, blur: 16 },
    },
    recipes: {
      ...paper.recipes,
      button: { ...paper.recipes.button, shape: id === "clay" ? "capsule" : "rounded" },
      chip: { ...paper.recipes.chip, shape: "rounded" },
      search: { ...paper.recipes.search, shape: "rounded" },
      row: { ...paper.recipes.row, separator: p.separator },
    },
  };
  const result = defineTheme({ ...doc, chart: themeChart(doc, "split") });
  built.set(id, result);
  return result;
}

/** Replace editable sections, retaining identity, branding and unrelated app recipes. */
export function applyPreset(
  doc: ThemeDocument,
  id: PresetId,
  locks: readonly ThemeSection[] = [],
): ThemeDocument {
  const preset = themePreset(id);
  const source = (k: ThemeSection) => (locks.includes(k) ? doc : preset);
  const colours = source("colours"),
    shape = source("shape"),
    type = source("typography"),
    layout = source("layout"),
    surface = source("surfaces");
  const form = (key: "phone" | "desktop") => {
    const { density } = layout.form[key];
    const { textSize } = type.form[key];
    return {
      ...(density === undefined ? {} : { density }),
      ...(textSize === undefined ? {} : { textSize }),
    };
  };
  const { scrimOpacity: _old, ...palette } = colours.tokens.color;
  const { scrimOpacity } = surface.tokens.color;
  const { chart: _previous, ...rest } = doc;
  return {
    ...rest,
    ...(colours.chart ? { chart: colours.chart } : {}),
    tokens: {
      ...doc.tokens,
      color: scrimOpacity ? { ...palette, scrimOpacity } : palette,
      shape: shape.tokens.shape,
      type: type.tokens.type,
      space: layout.tokens.space,
      elevation: surface.tokens.elevation,
      duration: source("motion").tokens.duration,
    },
    form: { phone: form("phone"), desktop: form("desktop") },
    material: surface.material,
    recipes: {
      ...doc.recipes,
      button: shape.recipes.button,
      chip: { ...doc.recipes.chip, shape: shape.recipes.chip.shape },
      search: shape.recipes.search,
      section: layout.recipes.section,
      row: { ...doc.recipes.row, separator: layout.recipes.row.separator },
    },
  };
}
