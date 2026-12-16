import { CHART_SCHEMES, chartDistance, SERIES_DISTANCE } from "@keel-kit/tokens";
import { expect, it } from "vitest";
import {
  applyPreset,
  colourTheme,
  PRESET_IDS,
  THEME_SECTIONS,
  themePreset,
} from "../src/authoring.ts";
import { ledger, paper } from "../src/fixtures.ts";
import {
  checkTheme,
  defineTheme,
  migrateTheme,
  parseTheme,
  resolveTheme,
  themeSet,
} from "../src/index.ts";

it("upgrades old surfaces without changing the source or resolved colours", () => {
  const { popover: _popover, ...surfaces } = paper.material.surfaces;
  const old = { ...paper, version: 1, material: { ...paper.material, surfaces } };
  expect(migrateTheme(old)).toMatchObject({ ok: true, value: { applied: [1] } });
  const result = parseTheme(old, "strict");
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  expect(result.value.theme).toEqual(paper);
  expect(parseTheme({ ...paper, version: 1 }, "strict").ok).toBe(false);
  expect(parseTheme({ ...old, chart: themePreset("clay").chart }, "strict").ok).toBe(false);
  expect(checkTheme({ ...old, material: null })[0]?.path).toBe("material.surfaces");
  expect(old.material.surfaces).not.toHaveProperty("popover");
  expect(parseTheme({ ...old, version: 2 }, "strict").ok).toBe(false);
});
it("composes independent sections while retaining the host identity", () => {
  const source = themePreset("sea-glass");
  const next = applyPreset(source, "clay", ["typography", "colours"]);
  expect(next.id).toBe(source.id);
  expect(next.chart).toEqual(source.chart);
  expect(next.tokens.type).toEqual(source.tokens.type);
  expect(next.form.phone.density).toBe("spacious");
  expect(next.recipes.button.shape).toBe("capsule");
  expect(
    resolveTheme(source, "dark", "phone", { reducedTransparency: true, increasedContrast: false })
      .material.surfaces.popover,
  ).toBe("solid");
});
it("keeps the chart legible without changing page colours for a different scheme", () => {
  for (const id of PRESET_IDS) {
    const theme = themePreset(id);
    for (const scheme of CHART_SCHEMES) {
      const doc = colourTheme(theme, { seed: "#007e75", accent: "muted", ground: "warm" }, scheme);
      const parsed = parseTheme(JSON.parse(JSON.stringify(doc)), "strict");
      expect(parsed.ok).toBe(true);
      if (!parsed.ok || !doc.chart) throw new Error("Expected an editable palette");
      expect(parsed.value.theme.chart).toEqual(doc.chart);
      expect(chartDistance(doc.chart.dark)).toBeGreaterThanOrEqual(SERIES_DISTANCE);
      expect(doc.tokens.color).toEqual(
        colourTheme(theme, { seed: "#007e75", accent: "muted", ground: "warm" }, "split").tokens
          .color,
      );
    }
  }
});

it("keeps host choices separate from preset identity and locked sections", () => {
  const themes = themeSet(paper, ledger, ...PRESET_IDS.map(themePreset));
  expect(themes.get("studio-paper")).toBe(themePreset("paper"));
  const edited = defineTheme({
    ...ledger,
    tokens: { ...ledger.tokens, color: { ...ledger.tokens.color, scrimOpacity: { dark: 0.41 } } },
  });
  expect(applyPreset(edited, "clay", THEME_SECTIONS)).toEqual(edited);
  const next = applyPreset(edited, "clay", ["surfaces"]);
  expect(next.tokens.color.scrimOpacity).toEqual({ dark: 0.41 });
  expect(next.recipes.chip.selectedStyle).toBe(ledger.recipes.chip.selectedStyle);
  expect(applyPreset(edited, "clay", ["colours"]).tokens.color.scrimOpacity).toBeUndefined();
});

it("keeps an original seed when legible and saves exact chart colours for each mode", () => {
  const doc = colourTheme(themePreset("sea-glass"), {
    seed: "#4654a4",
    accent: "original",
    ground: "tinted",
  });
  expect(doc.tokens.color.pin?.light).toEqual({
    bg: "#f2f4fe",
    "bg-raised": "#fdfdff",
    "accent-fill": "#4654a4",
    "accent-ink": "#ffffff",
  });
  expect(doc.tokens.color.pin?.dark?.["accent-fill"]).toBe("#5565b6");
  expect(doc.chart).toEqual({
    scheme: "split",
    light: ["#5160ad", "#955600", "#5a720c"],
    dark: ["#9aadff", "#e9a15b", "#a4bf64"],
  });
  const invalid = { ...doc, chart: { ...doc.chart, light: ["#ffffff", "#ffffff", "#ffffff"] } };
  const issues = checkTheme(invalid);
  expect(issues).toContainEqual(
    expect.objectContaining({ kind: "series-distance", path: "chart.light" }),
  );
  expect(issues).toContainEqual(
    expect.objectContaining({ kind: "contrast", path: "chart.light.0" }),
  );
});
