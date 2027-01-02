import { ICON_STROKES } from "@keel-kit/icons";
import { MATERIAL_SURFACES, MODES, type Mode, toCssVariables } from "@keel-kit/tokens";
import {
  FORMS,
  type Form,
  PRIMITIVE_IDS,
  recipeAttributeName,
  recipeAttributes,
} from "@keel-kit/ui-contracts";
import { type ResolvedTheme, resolveChartLines, resolveTheme, type Theme } from "./index.ts";

export const LAYER_ORDER =
  "@layer ui.reset, ui.tokens, ui.base, ui.recipes, ui.states, ui.content, app;";
function quoted(s: string): string {
  return (
    '"' + s.replace(/[\p{Cc}"\\<]/gu, (ch) => "\\" + ch.codePointAt(0)?.toString(16) + " ") + '"'
  );
}
function declarations(vars: Readonly<Record<string, string>>): string {
  return Object.entries(vars)
    .map(([name, value]) => `  ${name}: ${value};`)
    .join("\n");
}

/** The tokens of one resolved scope, with its chart lines. */
function scopeVariables(resolved: ResolvedTheme): Readonly<Record<string, string>> {
  const lines = resolveChartLines(resolved);
  return {
    ...toCssVariables(resolved.tokens),
    ...Object.fromEntries(lines.map((hex, i) => ["--ui-chart-" + (i + 1), hex])),
  };
}

/** Active token values for an isolated document that cannot inherit the parent cascade. */
export function projectDocument(theme: Theme, mode: Mode, form: Form): string {
  const values = declarations(scopeVariables(resolveTheme(theme, mode, form)));
  return ":root{color-scheme:" + mode + ";" + values.replaceAll("<", "\\3c ") + "}";
}

export function projectWeb(
  t: Theme,
  o?: { scope?: ":root" | ":host" | { instance: string } },
): { readonly css: string } {
  const scope = (extra: string): string => {
    const attrs = `[data-theme=${quoted(t.id)}]${extra}`;
    if (typeof o?.scope === "object")
      return "[data-ui-instance=" + quoted(o.scope.instance) + "]" + attrs;
    return o?.scope === ":host" ? `:host(${attrs})` : `:root${attrs}`;
  };
  const vars: Record<string, string> = {
    "--ui-icon-stroke": String(ICON_STROKES[t.icons.stroke]),
    "--ui-frost-opacity": String(t.material.frost.opacity),
    "--ui-frost-blur": t.material.frost.blur + "px",
  };
  if (t.brand) {
    vars["--ui-brand-name"] = quoted(t.brand.name);
    vars["--ui-brand-initial"] = quoted(t.brand.initial);
    if (t.brand.gradient)
      vars["--ui-brand-gradient"] = "linear-gradient(" + t.brand.gradient.join(", ") + ")";
  }
  for (const [key, value] of Object.entries(t.vocabulary))
    vars["--ui-" + recipeAttributeName(key).slice(5)] = value;
  const solid: Record<string, string> = {};
  for (const surface of MATERIAL_SURFACES) {
    const key = "--ui-material-" + surface;
    vars[key] = t.material.surfaces[surface];
    solid[key] = "solid";
  }
  for (const id of PRIMITIVE_IDS) {
    for (const [attr, value] of Object.entries(recipeAttributes(id, t.recipes[id])))
      vars[`--ui-recipe-${id}-${attr.slice(5)}`] = value;
  }
  const rules = [LAYER_ORDER, "@layer ui.tokens {", scope("") + " {", declarations(vars), "}"];
  for (const mode of MODES)
    for (const form of FORMS) {
      rules.push(
        scope(`[data-mode="${mode}"][data-form="${form}"]`) + " {",
        "  color-scheme: " + mode + ";",
        declarations(scopeVariables(resolveTheme(t, mode, form))),
        "}",
      );
    }
  rules.push(
    "@media (prefers-reduced-transparency: reduce), (prefers-contrast: more) {",
    scope("") + " {",
    declarations(solid),
    "}",
    "}",
    "}",
  );
  return { css: rules.join("\n") + "\n" };
}
