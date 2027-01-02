import { resolveChartLines, resolveTheme } from "@keel-kit/theme";
import { themePreset } from "@keel-kit/theme/authoring";
import { projectDocument, projectWeb } from "@keel-kit/theme/web";
import { expect, it } from "vitest";
import {
  type FigureDrawing,
  type FigureNode,
  figureSvg,
  tokenPaint,
  variablePaint,
} from "../src/index.ts";

const drawing = (nodes: readonly FigureNode[], label = "Two of five"): FigureDrawing => ({
  width: 120,
  height: 24,
  label,
  nodes,
  hits: [],
});

it("writes SVG names, rounds positions and escapes every text", () => {
  const svg = figureSvg(
    drawing(
      [
        { tag: "line", attributes: { x1: 0, y1: 1 / 3, x2: 10, y2: 4, strokeWidth: 1.5 } },
        {
          tag: "text",
          attributes: { x: 0, y: 12, fontFamily: '"A", serif', fontSize: 12, textAnchor: "end" },
          text: "<b> & \u0000",
        },
      ],
      'A "label"',
    ),
  );
  expect(svg).toBe(
    '<svg xmlns="http://www.w3.org/2000/svg" role="img" aria-label="A &quot;label&quot;" width="120" height="24" viewBox="0 0 120 24">' +
      '<line x1="0" y1="0.33" x2="10" y2="4" stroke-width="1.5"/>' +
      '<text x="0" y="12" font-family="&quot;A&quot;, serif" font-size="12" text-anchor="end">&lt;b&gt; &amp; \uFFFD</text></svg>',
  );
});

it("refuses a position that is not a number", () => {
  const circle: FigureNode = { tag: "circle", attributes: { cx: Number.NaN, cy: 1, r: 1 } };
  expect(() => figureSvg(drawing([circle]))).toThrow(
    "nodes[0] (circle).cx must be a finite number",
  );
  const path: FigureNode = { tag: "path", attributes: { d: "MNaN 0L1 1" } };
  expect(() => figureSvg(drawing([path]))).toThrow("nodes[0] (path).d must be a finite number");
});

it("names only variables that a theme's page defines", () => {
  const theme = themePreset("clay");
  const resolved = resolveTheme(theme, "light", "phone");
  const { css } = projectWeb(theme);
  const { radius, ...paint } = variablePaint(resolved.tokens);
  const names = JSON.stringify(paint).match(/--[a-z0-9-]+/g) ?? [];
  expect(names).toHaveLength(12);
  const page = projectDocument(theme, "light", "phone");
  for (const name of names) {
    expect(css).toContain(`${name}:`);
    expect(page).toContain(`${name}:`);
  }

  const fixed = tokenPaint(resolved.tokens, resolveChartLines(resolved));
  expect(fixed.radius).toBe(radius);
  for (const ink of [fixed.ground, fixed.text, ...fixed.series, ...Object.values(fixed.tone)])
    expect(ink).toMatch(/^#[0-9a-f]{6}$/);
});
