import { parseTheme, resolveTheme, type ThemeDocument } from "@keel-kit/theme";
import { THEME_SECTIONS, type ThemeSection } from "@keel-kit/theme/authoring";
import { ACCENTS, GROUNDS, type PaletteSeed, parseHex } from "@keel-kit/tokens";
export interface Project {
  doc: ThemeDocument;
  locks: readonly ThemeSection[];
  palette: PaletteSeed;
}
export function startProject(doc: ThemeDocument): Project {
  const parsed = parseTheme(doc, "lenient");
  if (!parsed.ok) throw Error(parsed.error.message);
  return {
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
    const sections = THEME_SECTIONS.filter((s) => locks.includes(s));
    const accent = ACCENTS.find((v) => v === p.accent),
      ground = GROUNDS.find((v) => v === p.ground),
      seed = parseHex(p.seed);
    const parsed = parseTheme(data.doc, "strict");
    if (!parsed.ok || !seed || !accent || !ground || sections.length !== locks.length) return null;
    return {
      doc: { ...parsed.value.theme, id },
      locks: sections,
      palette: { seed, accent, ground },
    };
  } catch {
    return null;
  }
}
export function download(name: string, data: unknown): void {
  const a = document.createElement("a");
  a.download = name;
  const text = typeof data === "string";
  a.href = URL.createObjectURL(
    new Blob([text ? data : JSON.stringify(data, null, 2)], {
      type: text ? "text/plain" : "application/json",
    }),
  );
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
}
