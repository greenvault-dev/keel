import type { Theme, ThemeSet } from "@keel-kit/theme";
import { firstPaint, LAYER_ORDER, projectWeb } from "@keel-kit/theme/web";

interface Options {
  themes: ThemeSet<string> | readonly Theme[];
  storageKey?: string;
  fonts?: readonly string[];
}
export function themePlugin(o: Options): {
  name: string;
  transformIndexHtml(html: string): string;
} {
  const themes = "themes" in o.themes ? o.themes.themes : o.themes;
  const t = themes[0];
  if (!t) throw new Error("themePlugin requires a theme");
  const head = firstPaint(
    t,
    { theme: t.id, mode: t.defaultMode },
    { storageKey: o.storageKey ?? "ui-theme", fonts: o.fonts ?? [] },
  ).headHtml;
  const css = themes
    .slice(1)
    .map((x) => projectWeb(x).css)
    .join("");
  return {
    name: "keel-theme",
    transformIndexHtml(html) {
      return html.replace(
        /<head\b[^>]*>/i,
        (m) => m + "<style>" + LAYER_ORDER + css + "</style>" + head,
      );
    },
  };
}
