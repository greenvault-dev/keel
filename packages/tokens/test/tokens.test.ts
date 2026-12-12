import { InvariantError } from "@keel-kit/result";
import { describe, expect, expectTypeOf, it } from "vitest";
import { z } from "zod";
import {
  PINNED_PALETTE,
  PINNED_SCRIM_OPACITY,
  RAMP_FIXTURES,
  SAMPLE_SEEDS,
} from "../src/fixtures.ts";
import {
  COLOR_ROLES,
  type ColorRole,
  contrastRatio,
  contrastReport,
  DURATION_SCALES,
  type Duration,
  type DurationScale,
  deltaEOk,
  type FontFace,
  generateRamp,
  generateSeries,
  type Hex,
  type HueSeed,
  MODES,
  type Mode,
  nestedRadius,
  RAMP_SYSTEMS,
  resolveTokens,
  type TokenSeeds,
  toCssVariables,
  toHex,
  toNativeTokens,
  toOklch,
} from "../src/index.ts";
import { TokenSeedsSchema } from "../src/schema.ts";

/**
 * The per-mode lightness curve every ramp lands on, fixed here (step 1 the page
 * ground, 12 the strongest text), not read from the generator.
 */
const CURVE: Record<Mode, readonly number[]> = {
  light: [0.992, 0.978, 0.955, 0.93, 0.905, 0.875, 0.835, 0.775, 0.56, 0.51, 0.47, 0.26],
  dark: [0.175, 0.205, 0.245, 0.28, 0.315, 0.36, 0.425, 0.515, 0.72, 0.77, 0.82, 0.95],
};

/** The sample seeds with light-mode pins. */
const withPins = (pin: Partial<Record<ColorRole, Hex>>): TokenSeeds => ({
  ...SAMPLE_SEEDS,
  color: { ...SAMPLE_SEEDS.color, pin: { light: pin } },
});

/** The sample seeds with the page ground pinned in one mode. */
const onGround = (mode: Mode, bg: Hex): TokenSeeds => ({
  ...SAMPLE_SEEDS,
  color: { ...SAMPLE_SEEDS.color, pin: { [mode]: { bg } } },
});

/** The washes and raised grounds that sit just off the page ground. */
const WASHES = ["bg-raised", "bg-elevated", "bg-inset", "accent-soft", "selection"] as const;

/** The least contrast between a wash and its page ground; the closest unpinned pair is about 1.04. */
const WASH_MIN_RATIO = 1.03;

const face = (family: string, fallback: string[]): FontFace => ({ family, fallback });

const withScrim = (light: number): unknown => ({
  ...SAMPLE_SEEDS,
  color: { ...SAMPLE_SEEDS.color, scrimOpacity: { light } },
});

/** Seeds across the schema's range: hues every 60 degrees, chroma from grey to the maximum. */
const SEED_GRID: readonly HueSeed[] = [0, 60, 120, 160, 240, 300].flatMap((hue) =>
  [0, 0.1, 0.2, 0.3, 0.4].map((chroma) => ({ hue, chroma })),
);

describe("generateRamp", () => {
  it.each(RAMP_FIXTURES)("$name $system $mode reproduces its golden steps", (f) => {
    expect(generateRamp(f.system, f.seed, f.mode)).toEqual(f.steps);
  });

  it("orders steps by lightness away from the ground", () => {
    for (const f of RAMP_FIXTURES) {
      const ratios = f.steps.map((s) => contrastRatio(s, f.steps[0] ?? s));
      for (let i = 1; i < ratios.length; i++)
        expect(ratios[i] ?? 0).toBeGreaterThanOrEqual((ratios[i - 1] ?? 0) - 0.01);
    }
  });

  it.each(RAMP_SYSTEMS)("puts every %s step on the lightness curve of its mode", (system) => {
    for (const mode of MODES)
      for (const seed of SEED_GRID)
        generateRamp(system, seed, mode).forEach((hex, i) => {
          expect(
            Math.abs(toOklch(hex).l - (CURVE[mode][i] ?? 0)),
            `${hex} step ${i + 1}`,
          ).toBeLessThan(0.01);
        });
  });
});

describe("generateSeries", () => {
  it.each(MODES)("keeps 8 series at least 8 apart in %s", (mode) => {
    const s = generateSeries(8, mode);
    expect(s).toHaveLength(8);
    for (let i = 0; i < s.length; i++)
      for (let j = i + 1; j < s.length; j++)
        expect(deltaEOk(s[i] ?? "#000000", s[j] ?? "#000000")).toBeGreaterThanOrEqual(8);
  });

  it("is a stable prefix and rejects a bad count", () => {
    expect(generateSeries(3, "light")).toEqual(generateSeries(8, "light").slice(0, 3));
    expect(generateSeries(0, "dark")).toEqual([]);
    expect(() => generateSeries(2.5, "dark")).toThrow(InvariantError);
  });

  it.each(MODES)("keeps the schema's maximum of 16 series at least 8 apart in %s", (mode) => {
    const s = generateSeries(16, mode);
    expect(s).toHaveLength(16);
    for (let i = 0; i < s.length; i++)
      for (let j = i + 1; j < s.length; j++)
        expect(deltaEOk(s[i] ?? "#000000", s[j] ?? "#000000")).toBeGreaterThanOrEqual(8);
  });
});

describe("resolveTokens", () => {
  it.each(MODES)("meets every contrast floor in %s, in both ramp systems", (mode) => {
    for (const system of ["oklch", "cubehelix"] as const) {
      const t = resolveTokens({ ...SAMPLE_SEEDS, color: { ...SAMPLE_SEEDS.color, system } }, mode);
      expect(contrastReport(t).filter((r) => !r.pass)).toEqual([]);
      for (const hex of t.series) expect(contrastRatio(hex, t.color.bg)).toBeGreaterThanOrEqual(3);
    }
  });

  it.each(MODES)("meets every floor for unpinned seeds across the seed range in %s", (mode) => {
    const misses: string[] = [];
    for (const system of RAMP_SYSTEMS)
      for (const neutral of SEED_GRID)
        for (const accent of [
          { hue: 30, chroma: 0.16 },
          { hue: 145, chroma: 0.4 },
          { hue: 255, chroma: 0.4 },
        ]) {
          const color = { ...SAMPLE_SEEDS.color, system, neutral, accent };
          for (const r of contrastReport(resolveTokens({ ...SAMPLE_SEEDS, color }, mode)))
            if (!r.pass)
              misses.push(`${system} ${JSON.stringify(neutral)} ${r.floor.fg}/${r.floor.bg}`);
        }
    expect(misses).toEqual([]);
  });

  describe.each(MODES)("keeps status text legible on a pinned ground in %s", (mode) => {
    // Every fourth grey from black to white, a quarter of the range per test so each stays short.
    it.each([0, 64, 128, 192])("for greys from %i", (from) => {
      const misses: string[] = [];
      for (let v = from; v < from + 64; v += 4) {
        const bg = `#${v.toString(16).padStart(2, "0").repeat(3)}` as const;
        const seeds = {
          ...SAMPLE_SEEDS,
          color: { ...SAMPLE_SEEDS.color, pin: { [mode]: { bg } } },
        };
        for (const r of contrastReport(resolveTokens(seeds, mode)))
          if (!r.pass && r.floor.fg.includes(".")) misses.push(`${bg} ${r.floor.fg}/${r.floor.bg}`);
      }
      expect(misses).toEqual([]);
    });
  });

  it.each(MODES)("moves washes and raised grounds with a pinned ground in %s", (mode) => {
    const base = resolveTokens(SAMPLE_SEEDS, mode).color;
    for (const bg of ["#f0e6d2", "#fafafa", "#050505", "#2a1a40"] as const) {
      const t = resolveTokens(onGround(mode, bg), mode);
      expect(
        contrastReport(t).filter((r) => !r.pass),
        bg,
      ).toEqual([]);
      const shift = toOklch(bg).l - toOklch(base.bg).l;
      for (const role of WASHES) {
        const moved = toOklch(t.color[role]).l - toOklch(base[role]).l;
        // Each wash follows the ground's lightness.
        expect(Math.sign(moved), `${bg} ${role}`).toBe(Math.sign(Math.round(shift * 100)));
        // And, where the ground leaves room on both sides, stays on its side of it. Near black or
        // white a wash flips sides instead (checked by the separation test below).
        if (bg === "#f0e6d2" || bg === "#2a1a40")
          expect(Math.sign(toOklch(t.color[role]).l - toOklch(bg).l), `${bg} ${role} side`).toBe(
            Math.sign(toOklch(base[role]).l - toOklch(base.bg).l),
          );
      }
    }
  });

  it.each(MODES)(
    "keeps every wash visibly off a pinned ground, black and white included, in %s",
    (mode) => {
      const base = resolveTokens(SAMPLE_SEEDS, mode);
      /** Each wash's contrast with the page ground, unpinned: the separation a pin must keep. */
      const separation = (t: typeof base): Record<string, number> => ({
        ...Object.fromEntries(
          WASHES.map((role) => [role, contrastRatio(t.color[role], t.color.bg)]),
        ),
        ...Object.fromEntries(
          Object.entries(t.status).map(([tone, s]) => [
            `${tone}.soft`,
            contrastRatio(s.soft, t.color.bg),
          ]),
        ),
      });
      const want = separation(base);
      const misses: string[] = [];
      for (const bg of ["#000000", "#050505", "#ffffff", "#fafafa"] as const) {
        const t = resolveTokens(onGround(mode, bg), mode);
        for (const r of contrastReport(t))
          if (!r.pass) misses.push(`${bg} ${r.floor.fg}/${r.floor.bg}`);
        for (const [ref, ratio] of Object.entries(separation(t)))
          if (ratio < Math.max(WASH_MIN_RATIO, 0.98 * (want[ref] ?? 0)))
            misses.push(`${bg} ${ref} ${ratio.toFixed(3)}`);
      }
      expect(misses).toEqual([]);
    },
  );

  it.each(MODES)(
    "keeps a pinned grey ground clean wherever primary text can reach it in %s",
    (mode) => {
      const misses: string[] = [];
      for (let v = 0; v <= 255; v += 4) {
        const bg = `#${v.toString(16).padStart(2, "0").repeat(3)}` as const;
        if (Math.max(contrastRatio("#000000", bg), contrastRatio("#ffffff", bg)) < 7) continue;
        for (const r of contrastReport(resolveTokens(onGround(mode, bg), mode)))
          if (!r.pass) misses.push(`${bg} ${r.floor.fg}/${r.floor.bg}`);
      }
      expect(misses).toEqual([]);
    },
  );

  it.each(MODES)("reproduces a pinned palette exactly in %s", (mode) => {
    const pin = PINNED_PALETTE[mode];
    const scrimOpacity = { [mode]: PINNED_SCRIM_OPACITY[mode] };
    const t = resolveTokens(
      { ...SAMPLE_SEEDS, color: { ...SAMPLE_SEEDS.color, pin: { [mode]: pin }, scrimOpacity } },
      mode,
    );
    for (const role of COLOR_ROLES)
      if (pin[role] !== undefined) expect(t.color[role]).toBe(pin[role]);
    expect(t.scrimOpacity).toBe(PINNED_SCRIM_OPACITY[mode]);
    expect(toNativeTokens(t).scrim).toBe(`rgba(0, 0, 0, ${PINNED_SCRIM_OPACITY[mode]})`);
  });

  it("lowercases a pin written in capitals and treats a malformed pin as a bug", () => {
    const t = resolveTokens(withPins({ bg: "#F2F2F7" }), "light");
    expect(t.color.bg).toBe("#f2f2f7");
    expect(toCssVariables(t)["--ui-color-bg"]).toBe("#f2f2f7");
    expect(() => resolveTokens(withPins({ bg: "#red" }), "light")).toThrow(InvariantError);
  });

  it("draws the focus ring in a pinned accent fill", () => {
    const fill = resolveTokens(withPins({ "accent-fill": "#d00000" }), "light");
    expect(fill.color.focus).toBe("#d00000");
    const ink = resolveTokens(withPins({ "accent-ink": "#ffffff" }), "light");
    expect(ink.color.focus).toBe(ink.color["accent-fill"]);
  });

  it("reports a pinned colour that misses its floor instead of moving it", () => {
    const t = resolveTokens(
      {
        ...SAMPLE_SEEDS,
        color: { ...SAMPLE_SEEDS.color, pin: { light: { "fg-muted": "#bbbbbb" } } },
      },
      "light",
    );
    expect(t.color["fg-muted"]).toBe("#bbbbbb");
    const misses = contrastReport(t).filter((r) => !r.pass);
    expect(misses.map((r) => `${r.floor.fg}/${r.floor.bg}`)).toContain("fg-muted/bg");
  });

  it("derives sizes, space and durations from the seeds", () => {
    const t = resolveTokens(SAMPLE_SEEDS, "dark");
    expect(t.space[4]).toBe(16);
    expect(t.text.body.size).toBe(17);
    expect(t.duration).toEqual(DURATION_SCALES.standard);
    expect(t.radius.control).toBe(9999);
    expect(nestedRadius(26, 8)).toBe(18);
    expect(nestedRadius(6, 8)).toBe(2);
    const flat = resolveTokens({ ...SAMPLE_SEEDS, elevation: "none" }, "light");
    expect(flat.elevation.high).toEqual([]);
  });
});

/** The distance between two hues in degrees, 0 to 180. */
const hueDistance = (a: number, b: number): number => {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
};

/** The washes that take a pinned ground's hue and chroma; the neutral status wash is one of them. */
const NEUTRAL_WASHES = ["bg-raised", "bg-elevated", "bg-inset"] as const;

/** Each neutral wash and every status wash of a token set, by name. */
const washesOf = (t: ReturnType<typeof resolveTokens>): Record<string, Hex> => ({
  ...Object.fromEntries(WASHES.map((role) => [role, t.color[role]])),
  ...Object.fromEntries(Object.entries(t.status).map(([tone, s]) => [`${tone}.soft`, s.soft])),
});

/** Each derived wash's contrast with the page ground, by name. */
const separationOf = (t: ReturnType<typeof resolveTokens>): Record<string, number> =>
  Object.fromEntries(
    Object.entries(washesOf(t)).map(([ref, hex]) => [ref, contrastRatio(hex, t.color.bg)]),
  );

describe("washes on a tinted pinned ground", () => {
  // Measured: on the cream ground #f5efe0 (OKLCH C 0.0209, H 88.7) the raised grounds were the grey
  // #f4f4f4 (C 0) before washes took the ground's tint; now they are #faf3e4 (C 0.0212, H 85.9) and
  // bg-inset is #ede7d9 (C 0.0198, H 87.5). The hue and chroma tolerances cover 8-bit rounding.
  const HUE_TOLERANCE = 4;
  const CHROMA_TOLERANCE = 0.003;

  it("tints the raised grounds of a cream ground instead of leaving them grey", () => {
    const ground = toOklch("#f5efe0");
    const t = resolveTokens(onGround("light", "#f5efe0"), "light");
    expect(t.color["bg-raised"]).toBe("#faf3e4");
    expect(t.color["bg-inset"]).toBe("#ede7d9");
    for (const hex of [...NEUTRAL_WASHES.map((r) => t.color[r]), t.status.neutral.soft]) {
      const wash = toOklch(hex);
      expect(hueDistance(wash.h, ground.h), hex).toBeLessThanOrEqual(HUE_TOLERANCE);
      expect(Math.abs(wash.c - ground.c), hex).toBeLessThanOrEqual(CHROMA_TOLERANCE);
    }
  });

  it.each([
    ["light", "#f5efe0"],
    ["light", "#f0e6d2"],
    ["dark", "#2a1a40"],
    ["dark", "#1f2a24"],
    ["dark", "#1b3a8c"],
  ] as const)("keeps every wash's contrast and a clean report in %s on %s", (mode, bg) => {
    const home = resolveTokens(SAMPLE_SEEDS, mode);
    const t = resolveTokens(onGround(mode, bg), mode);
    expect(contrastReport(t).filter((r) => !r.pass)).toEqual([]);
    const want = washesOf(home);
    for (const [ref, hex] of Object.entries(washesOf(t))) {
      const kept = contrastRatio(hex, bg) / contrastRatio(want[ref] ?? hex, home.color.bg);
      // Measured within 0.6 % of the unpinned separation on these grounds.
      expect(kept, `${bg} ${ref}`).toBeGreaterThanOrEqual(0.995);
      expect(kept, `${bg} ${ref}`).toBeLessThanOrEqual(1.01);
    }
    const ground = toOklch(bg);
    for (const role of NEUTRAL_WASHES) {
      const wash = toOklch(t.color[role]);
      expect(hueDistance(wash.h, ground.h), `${bg} ${role}`).toBeLessThanOrEqual(HUE_TOLERANCE);
      expect(Math.abs(wash.c - ground.c), `${bg} ${role}`).toBeLessThanOrEqual(CHROMA_TOLERANCE);
    }
  });

  it("keeps each status wash in its own hue, taking the ground's chroma where that is larger", () => {
    // Measured on #2a1a40 (C 0.0704): every status wash keeps its hue within 3 degrees and rises from
    // C 0.046 on the neutral ground to about the ground's chroma (warning, at C 0.065, is held by the
    // gamut at its lightness).
    const hues = SAMPLE_SEEDS.color.status;
    for (const [mode, bg] of [
      ["light", "#f5efe0"],
      ["dark", "#2a1a40"],
      ["light", "#ffd23f"],
    ] as const) {
      const t = resolveTokens(onGround(mode, bg), mode);
      for (const tone of ["success", "warning", "danger", "info"] as const) {
        const soft = toOklch(t.status[tone].soft);
        expect(hueDistance(soft.h, hues[tone]), `${bg} ${tone}`).toBeLessThanOrEqual(HUE_TOLERANCE);
      }
      const accent = toOklch(t.color["accent-soft"]);
      expect(hueDistance(accent.h, SAMPLE_SEEDS.color.accent.hue), bg).toBeLessThanOrEqual(5);
    }
    const purple = resolveTokens(onGround("dark", "#2a1a40"), "dark");
    expect(toOklch(purple.status.danger.soft).c).toBeGreaterThan(0.068);
    expect(toOklch(resolveTokens(SAMPLE_SEEDS, "dark").status.danger.soft).c).toBeLessThan(0.05);
  });

  it("gives a grey accent's washes the ground's tint, as neutral washes", () => {
    // An accent seeded at chroma 0 has no hue to keep: on cream its washes take the cream's
    // (measured #ede7d9 and #e5dfd1, both H 87.5, C 0.020).
    const seeds = onGround("light", "#f5efe0");
    const t = resolveTokens(
      { ...seeds, color: { ...seeds.color, accent: { hue: 255, chroma: 0 } } },
      "light",
    );
    expect([t.color["accent-soft"], t.color.selection]).toEqual(["#ede7d9", "#e5dfd1"]);
  });

  it("lowers chroma, not hue or contrast, where the gamut cannot hold the ground's", () => {
    // Measured on the sunflower #ffd23f (C 0.1617, H 90.9): bg-raised sits lighter, at L 0.891, where
    // sRGB holds only C 0.1474 at that hue, so it is #ffd75a with the hue and contrast kept.
    const ground = toOklch("#ffd23f");
    const t = resolveTokens(onGround("light", "#ffd23f"), "light");
    expect(contrastReport(t).filter((r) => !r.pass)).toEqual([]);
    const raised = toOklch(t.color["bg-raised"]);
    expect(t.color["bg-raised"]).toBe("#ffd75a");
    expect(hueDistance(raised.h, ground.h)).toBeLessThanOrEqual(1);
    expect(raised.c).toBeLessThan(ground.c - 0.01);
    expect(contrastRatio(t.color["bg-raised"], "#ffd23f")).toBeGreaterThanOrEqual(1.037);
  });

  // One test per mode and tint, so each stays short on a slow machine.
  const MID_TONE_TINTS = [
    { c: 0, h: 0 },
    ...[0.05, 0.12].flatMap((c) => [30, 120, 210, 300].map((h) => ({ c, h }))),
  ];
  describe.each(MODES)("holds every derived surface off a mid-tone ground in %s", (mode) => {
    // Measured over this grid before surfaces held their separation: up to 120 of 420 tinted dark
    // grounds had a surface below 1.03, down to 1.000 (invisible), with nothing in the report. Now the
    // least is 1.037 in light and 1.054 in dark; a text floor that cannot be met beside it is reported,
    // and only where neither black nor white reaches 7 on the ground.
    it.each(MID_TONE_TINTS)("at chroma $c, hue $h", ({ c, h }) => {
      const home = separationOf(resolveTokens(SAMPLE_SEEDS, mode));
      const misses: string[] = [];
      for (let l = 0.4; l <= 0.76; l += 0.05) {
        const bg = toHex({ l, c, h });
        const t = resolveTokens(onGround(mode, bg), mode);
        for (const [ref, ratio] of Object.entries(separationOf(t)))
          if (ratio < Math.max(WASH_MIN_RATIO, 0.999 * (home[ref] ?? 0)))
            misses.push(`${bg} ${ref} ${ratio.toFixed(3)}`);
        const reachable = Math.max(contrastRatio("#000000", bg), contrastRatio("#ffffff", bg)) >= 7;
        if (reachable && contrastReport(t).some((r) => !r.pass)) misses.push(`${bg} report`);
      }
      expect(misses).toEqual([]);
    });
  });

  it("keeps the inset ground of a mid-grey page visible", () => {
    // #777777 used to give bg-inset #77787a at 1.013; it now keeps its 1.074 and more, and the text
    // floor no colour can meet there (fg at 7) is the one the report shows.
    const t = resolveTokens(onGround("light", "#777777"), "light");
    expect(t.color["bg-inset"]).toBe("#7c7d7f");
    expect(contrastRatio(t.color["bg-inset"], "#777777")).toBeGreaterThanOrEqual(1.074);
    expect(
      contrastReport(t)
        .filter((r) => !r.pass)
        .map((r) => `${r.floor.fg}/${r.floor.bg}`),
    ).toEqual(["fg/bg"]);
  });

  it("gives warm lines and text when the neutral seed takes the ground's hue", () => {
    // Lines and text follow the neutral seed, not the pinned ground: blue-grey with the sample seeds
    // (line #d2d6db, fg #222427), warm with the neutral seed at the cream's hue.
    const cream = toOklch("#f5efe0");
    const sample = resolveTokens(onGround("light", "#f5efe0"), "light");
    expect([sample.color.line, sample.color.fg]).toEqual(["#d2d6db", "#222427"]);
    const seeds = onGround("light", "#f5efe0");
    const t = resolveTokens(
      { ...seeds, color: { ...seeds.color, neutral: { hue: cream.h, chroma: 0.02 } } },
      "light",
    );
    expect([t.color.line, t.color["line-strong"], t.color.fg, t.color["fg-muted"]]).toEqual([
      "#dad6cb",
      "#bbb5a8",
      "#26241f",
      "#5f5a4f",
    ]);
    for (const role of ["line", "line-strong", "fg-muted"] as const)
      expect(hueDistance(toOklch(t.color[role]).h, cream.h), role).toBeLessThanOrEqual(
        HUE_TOLERANCE,
      );
    expect(contrastReport(t).filter((r) => !r.pass)).toEqual([]);
  });

  it.each([
    ["light", "#ffffff"],
    ["dark", "#000000"],
  ] as const)("leaves the washes of a pure grey ground as they were in %s on %s", (mode, bg) => {
    // Golden values from before washes took a ground's tint: a grey ground has none to give.
    const golden = {
      "#ffffff": ["#fbfafb", "#fbfafb", "#f4f7f9", "#f2f7ff", "#e5f0ff", "#e4ffe9", "#fff3f2"],
      "#000000": ["#101112", "#1b1c1f", "#090909", "#011128", "#001c3d", "#07200d", "#2a0f0d"],
    }[bg];
    const t = resolveTokens(onGround(mode, bg), mode);
    expect([
      ...WASHES.map((role) => t.color[role]),
      t.status.success.soft,
      t.status.danger.soft,
    ]).toEqual(golden);
  });

  it.each(MODES)("leaves an unpinned ground's washes on the ramps in %s", (mode) => {
    const t = resolveTokens(SAMPLE_SEEDS, mode);
    const golden = {
      light: ["#f7f8f9", "#fcfcfd", "#fcfcfd", "#eef0f2", "#e7f1ff", "#d9eaff", "#eef0f2"],
      dark: ["#161718", "#1f2122", "#27292c", "#101111", "#0d213a", "#0b294c", "#1f2122"],
    }[mode];
    expect([t.color.bg, ...WASHES.map((role) => t.color[role]), t.status.neutral.soft]).toEqual(
      golden,
    );
  });
});

describe("projections", () => {
  it("project one token set to CSS variables and native values that agree", () => {
    const t = resolveTokens(SAMPLE_SEEDS, "light");
    const css = toCssVariables(t);
    const native = toNativeTokens(t);
    expect(Object.keys(css).every((k) => k.startsWith("--ui-"))).toBe(true);
    expect(css["--ui-color-accent"]).toBe(native.colors.accent);
    expect(css["--ui-text-body-size"]).toBe(`${native.text.body.fontSize}px`);
    expect(css["--ui-text-body-weight"]).toBe(native.text.body.fontWeight);
    expect(css["--ui-font-mono"]).toBe("ui-monospace, monospace");
    expect(native.text.mono.fontFamily).toBe("monospace");
    expect(native.scrim).toBe("rgba(0, 0, 0, 0.32)");
    expect(css["--ui-shadow-flat"]).toBe("none");
    expect(native.shadow.low[0]?.color).toMatch(/^rgba\(/);
    expect(css["--ui-concentric"]).toBe(native.concentric ? "1" : "0");
    expect(css["--ui-density"]).toBe(native.density);
    const square = toCssVariables(
      resolveTokens(
        {
          ...SAMPLE_SEEDS,
          shape: { ...SAMPLE_SEEDS.shape, concentric: false },
          space: { unit: 4, density: "compact" },
        },
        "light",
      ),
    );
    expect(square["--ui-concentric"]).toBe("0");
    expect(square["--ui-density"]).toBe("compact");
  });

  it("writes font keywords unquoted in any case and escapes family names as CSS strings", () => {
    const t = resolveTokens(SAMPLE_SEEDS, "light");
    const css = toCssVariables({
      ...t,
      font: {
        ...t.font,
        text: face("Inter", ["-apple-system", "BlinkMacSystemFont", "Sans-Serif"]),
        display: face('A "B" \\ C\nD</style>', ["serif"]),
      },
    });
    expect(css["--ui-font-text"]).toBe('"Inter", -apple-system, BlinkMacSystemFont, Sans-Serif');
    expect(css["--ui-font-display"]).toBe('"A \\"B\\" \\\\ C\\a D\\3c /style>", serif');
  });

  it("treats a malformed colour in a token set as a bug", () => {
    const t = resolveTokens(SAMPLE_SEEDS, "light");
    const bad = {
      ...t,
      elevation: {
        ...t.elevation,
        low: [{ x: 0, y: 1, blur: 3, spread: 0, color: "#zzzzzz" as const, alpha: 0.1 }],
      },
    };
    expect(() => toCssVariables(bad)).toThrow(InvariantError);
  });
});

const pinned = (hex: string): unknown => ({
  ...SAMPLE_SEEDS,
  color: { ...SAMPLE_SEEDS.color, pin: { light: { bg: hex } } },
});

describe("TokenSeedsSchema", () => {
  it("accepts the sample seeds, lowercases an uppercase pin and rejects a short one", () => {
    expect(TokenSeedsSchema.safeParse(SAMPLE_SEEDS).success).toBe(true);
    expect(TokenSeedsSchema.parse(pinned("#f2f2f7")).color.pin?.light?.bg).toBe("#f2f2f7");
    expect(TokenSeedsSchema.parse(pinned("#F2F2F7")).color.pin?.light?.bg).toBe("#f2f2f7");
    expect(TokenSeedsSchema.safeParse(pinned("#fff")).success).toBe(false);
    expect(TokenSeedsSchema.safeParse(pinned("#f2f2fg")).success).toBe(false);
    expect(TokenSeedsSchema.safeParse({ ...SAMPLE_SEEDS, extra: 1 }).success).toBe(false);
  });

  it("converts to JSON Schema that still checks every pinned colour", () => {
    const json = JSON.stringify(z.toJSONSchema(TokenSeedsSchema));
    expect(json).toContain('"pattern":"^#[0-9a-fA-F]{6}$"');
    expect(json).not.toContain('"additionalProperties":{}');
  });

  it("accepts a scrim opacity per mode between 0 and 1", () => {
    expect(TokenSeedsSchema.safeParse(withScrim(0.25)).success).toBe(true);
    expect(TokenSeedsSchema.safeParse(withScrim(1.5)).success).toBe(false);
  });

  it("types the parsed value as TokenSeeds", () => {
    expectTypeOf(TokenSeedsSchema.parse(SAMPLE_SEEDS)).toEqualTypeOf<TokenSeeds>();
  });
});

describe("DURATION_SCALES", () => {
  it("is total over scales and durations", () => {
    expectTypeOf(DURATION_SCALES).toEqualTypeOf<
      Readonly<Record<DurationScale, Readonly<Record<Duration, number>>>>
    >();
    // @ts-expect-error a scale missing a duration is not a scale
    const partial: Readonly<Record<Duration, number>> = { instant: 0, fast: 1, base: 2 };
    expect(partial).toBeDefined();
  });
});
