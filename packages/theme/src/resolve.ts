import {
  type ChartLines,
  chartDistance,
  contrastRatio,
  contrastReport,
  deltaEOk,
  type Hex,
  MARK_CONTRAST,
  MATERIAL_SURFACES,
  MODES,
  type Mode,
  over,
  resolveTokens,
  SERIES_DISTANCE,
  spacedChartLines,
  type Tokens,
} from "@keel-kit/tokens";
import { FORMS, type Form, type Preferences } from "@keel-kit/ui-contracts";
import type { Theme, ThemeDocument, ThemeIssue } from "./document.ts";

export interface ResolvedTheme extends Omit<ThemeDocument, "tokens" | "form"> {
  readonly mode: Mode;
  readonly form: Form;
  readonly tokens: Tokens;
}

/** The active chart, including a local fallback for documents without saved lines. */
export function resolveChartLines({ chart, mode, tokens }: ResolvedTheme): ChartLines {
  return chart?.[mode] ?? spacedChartLines(mode, tokens.color["bg-raised"], tokens.series);
}

function tokensFor(t: ThemeDocument, mode: Mode, form: Form): Tokens {
  const { textSize, density } = t.form[form];
  const seeds = t.tokens;
  return resolveTokens(
    {
      ...seeds,
      type: { ...seeds.type, base: textSize ?? seeds.type.base },
      space: { ...seeds.space, density: density ?? seeds.space.density },
    },
    mode,
  );
}

export function resolveTheme(
  t: Theme,
  mode: Mode,
  form: Form,
  prefs?: Pick<Preferences, "reducedTransparency" | "increasedContrast">,
): ResolvedTheme {
  const surfaces = { ...t.material.surfaces };
  if (prefs?.reducedTransparency || prefs?.increasedContrast)
    for (const surface of MATERIAL_SURFACES) surfaces[surface] = "solid";
  return {
    ...t,
    mode,
    form,
    tokens: tokensFor(t, mode, form),
    material: { ...t.material, surfaces },
  };
}

// Provisional samples until the material measurement on devices.
export const SAMPLE_BACKDROPS: readonly Hex[] = Object.freeze([
  "#ffffff",
  "#000000",
  "#808080",
  "#ff0044",
  "#00ff88",
  "#0044ff",
] as const);
export function inspect(t: ThemeDocument): ThemeIssue[] {
  const issues: ThemeIssue[] = [];
  const { surfaces, frost } = t.material;
  const usesFrost = Object.values(surfaces).includes("frost");
  if (usesFrost && (frost.opacity === 1 || frost.blur === 0))
    issues.push({
      kind: "inert",
      path: "material.frost",
      message: "Frost needs a visible backdrop and a nonzero blur",
    });
  if (t.brand?.gradient && t.brand.gradient[0] === t.brand.gradient[1])
    issues.push({
      kind: "inert",
      path: "brand.gradient",
      message: "The two stops have the same colour",
    });
  for (const mode of MODES)
    for (const form of FORMS) {
      const tokens = tokensFor(t, mode, form);
      function floor(kind: ThemeIssue["kind"], path: string, ratio: number, min: number): void {
        if (ratio < min)
          issues.push({
            kind,
            path,
            mode,
            form,
            ratio,
            min,
            message: `${path} measures ${ratio}, below ${min}`,
          });
      }
      for (const r of contrastReport(tokens))
        floor("contrast", `tokens.color.${r.floor.fg}/${r.floor.bg}`, r.ratio, r.floor.min);
      if (usesFrost)
        for (const bg of SAMPLE_BACKDROPS) {
          const ground = over(tokens.color["bg-elevated"], frost.opacity, bg);
          floor(
            "material-legibility",
            "material.frost/" + bg,
            contrastRatio(tokens.color.fg, ground),
            4.5,
          );
        }
      if (t.chart) {
        const lines = t.chart[mode];
        floor("series-distance", "chart." + mode, chartDistance(lines), SERIES_DISTANCE);
        lines.forEach((line, i) =>
          floor(
            "contrast",
            "chart." + mode + "." + i,
            contrastRatio(line, tokens.color["bg-raised"]),
            MARK_CONTRAST,
          ),
        );
      }
      tokens.series.forEach((a, i) =>
        tokens.series
          .slice(0, i)
          .forEach((b, j) =>
            floor(
              "series-distance",
              `tokens.color.series.${j}/${i}`,
              deltaEOk(a, b),
              SERIES_DISTANCE,
            ),
          ),
      );
      floor(
        "field-text-floor",
        t.form[form].textSize === undefined ? "tokens.type.base" : `form.${form}.textSize`,
        tokens.text.body.size,
        16,
      );
      const { surface, card, row } = tokens.radius;
      if (tokens.concentric && (surface < card || card < row))
        issues.push({
          kind: "concentric",
          path: "tokens.shape",
          mode,
          form,
          message: "Nested radii must descend from surface to card to row",
        });
    }
  return issues;
}
