import { CHART_SCHEMES, chartDistance, SERIES_DISTANCE } from "@keel-kit/tokens";
import { expect, it } from "vitest";
import { applyPreset, colourTheme, PRESET_IDS, themePreset } from "../src/authoring.ts";
import { paper } from "../src/fixtures.ts";
import { parseTheme, resolveTheme } from "../src/index.ts";

it("upgrades old surfaces without changing the source or resolved colours", () => {
  const { popover: _popover, ...surfaces } = paper.material.surfaces;
  const old = { ...paper, version: 1, material: { ...paper.material, surfaces } };
  const result = parseTheme(old, "strict");
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  expect(result.value.theme).toEqual(paper);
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
