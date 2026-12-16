import { parseTheme, resolveTheme, type ThemeDocument } from "@keel-kit/theme";
import {
  PRESET_IDS,
  type PresetId,
  THEME_SECTIONS,
  type ThemeSection,
  themePreset,
} from "@keel-kit/theme/authoring";
import { ACCENTS, GROUNDS, type PaletteSeed, parseHex } from "@keel-kit/tokens";
export interface Project {
  doc: ThemeDocument;
  locks: readonly ThemeSection[];
  palette: PaletteSeed;
  preset: PresetId | undefined;
}
export function startProject(doc: ThemeDocument): Project {
  const parsed = parseTheme(doc, "lenient");
  if (!parsed.ok) throw Error(parsed.error.message);
  const preset = PRESET_IDS.find(
    (id) => themePreset(id).tokens.color.accent.hue === doc.tokens.color.accent.hue,
  );
  return {
    preset,
    doc: parsed.value.theme,
    locks: [],
    palette: {
      seed: resolveTheme(parsed.value.theme, "light", "phone").tokens.color["accent-fill"],
      accent: "original",
      ground: "tinted",
    },
  };
}
export function readProject(raw: string, id: string): Project | null {
  try {
    const data: unknown = JSON.parse(raw);
    if (
      !data ||
      typeof data !== "object" ||
      !("format" in data) ||
      data.format !== "keel-studio-1" ||
      !("palette" in data) ||
      !("doc" in data) ||
      !("locks" in data)
    )
      return null;
    const { palette: p, locks } = data;
    if (
      !Array.isArray(locks) ||
      !p ||
      typeof p !== "object" ||
      !("seed" in p) ||
      typeof p.seed !== "string" ||
      !("accent" in p) ||
      !("ground" in p)
    )
      return null;
    const preset = PRESET_IDS.find((candidate) => "preset" in data && candidate === data.preset);
    if ("preset" in data && !preset) return null;
    const sections = THEME_SECTIONS.filter((s) => locks.includes(s));
    const accent = ACCENTS.find((v) => v === p.accent),
      ground = GROUNDS.find((v) => v === p.ground),
      seed = parseHex(p.seed);
    const parsed = parseTheme(data.doc, "strict");
    if (!parsed.ok || !seed || !accent || !ground || sections.length !== locks.length) return null;
    return {
      preset,
      doc: { ...parsed.value.theme, id },
      locks: sections,
      palette: { seed, accent, ground },
    };
  } catch {
    return null;
  }
}
export function projectFile(project: Project): Project & { format: "keel-studio-1" } {
  return { ...project, format: "keel-studio-1" };
}
