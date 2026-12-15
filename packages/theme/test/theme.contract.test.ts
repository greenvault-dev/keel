import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { vitestApi } from "@keel-kit/contract-kit/vitest";
import { compareSnapshot, snapshotFlags } from "@keel-kit/guards/snapshot";
import { SAMPLE_SEEDS } from "@keel-kit/tokens/fixtures";
import { PRIMITIVE_IDS, RECIPE_PRESETS, RECIPE_VALUES } from "@keel-kit/ui-contracts";
import { expect, it } from "vitest";
import {
  checkTheme,
  defineTheme,
  migrateTheme,
  parseTheme,
  resolveTheme,
  THEME_JSON_SCHEMA,
  THEME_VERSION,
  themeSet,
} from "../src/index.ts";
import { parseWithLog } from "../src/parse.ts";
import { describeThemeConformance } from "../src/testing.ts";
import { firstPaint, projectWeb, rootAttributes } from "../src/web.ts";

const t = defineTheme({
  version: THEME_VERSION,
  id: "paper",
  label: "Paper",
  defaultMode: "system",
  tokens: SAMPLE_SEEDS,
  form: { phone: {}, desktop: { density: "compact", textSize: 16 } },
  material: {
    surfaces: {
      bar: "frost",
      sheet: "solid",
      peek: "solid",
      menu: "hairline",
      drawer: "solid",
      notice: "solid",
      card: "solid",
      toolbar: "solid",
    },
    frost: { opacity: 0.9, blur: 16 },
  },
  recipes: RECIPE_PRESETS.rounded,
  icons: { stroke: "regular" },
  vocabulary: { stateForm: "word", labelCase: "sentence", factFace: "sans", timeStyle: "clock" },
});
it("checks frost, concentric nesting and inert picks", () => {
  const bad = {
    ...t,
    material: { ...t.material, frost: { opacity: 0.1, blur: 0 } },
    tokens: { ...t.tokens, shape: { ...t.tokens.shape, surface: 1 } },
  };
  expect(new Set(checkTheme(bad).map((i) => i.kind))).toEqual(
    new Set(["material-legibility", "concentric", "inert"]),
  );
});
describeThemeConformance(
  () => ({
    themes: [t],
    snapshot(name, actual) {
      const result = compareSnapshot({
        path: fileURLToPath(new URL("snapshots/" + name + ".snap", import.meta.url)),
        actual,
        ...snapshotFlags(process.env),
      });
      expect(result.ok ? "ok" : result.error.message).toBe("ok");
    },
  }),
  vitestApi,
);

it("requires every primitive and both forms and rejects unknown versions", () => {
  expect(Object.keys(t.recipes)).toEqual(PRIMITIVE_IDS);
  expect(THEME_JSON_SCHEMA).toHaveProperty("properties.recipes.required", PRIMITIVE_IDS);
  for (const id of PRIMITIVE_IDS)
    expect(parseTheme({ ...t, recipes: { ...t.recipes, [id]: undefined } }, "lenient").ok, id).toBe(
      false,
    );
  expect(parseTheme({ ...t, form: { phone: {} } }, "strict").ok).toBe(false);
  expect(migrateTheme(t)).toMatchObject({ ok: true, value: { applied: [] } });
  expect(migrateTheme({ ...t, version: 99 })).toMatchObject({
    ok: false,
    error: { kind: "unknown-version" },
  });
  expect(themeSet(t).get("paper")).toBe(t);
  expect(() => themeSet(t, t)).toThrow();
});
it("repairs only named retirements in order", () => {
  const { button, ...rest } = t.recipes;
  const doc = { ...t, recipes: { ...rest, control: { edge: "round", old: "obsolete" } } };
  expect(parseTheme(doc, "strict").ok).toBe(false);
  const result = parseWithLog(doc, "lenient", {
    values: RECIPE_VALUES,
    changes: [
      { kind: "primitive-retired", since: "1.0.0", primitive: "control", replacement: "button" },
      {
        kind: "param-retired",
        since: "1.0.0",
        primitive: "button",
        param: "edge",
        replacement: "shape",
      },
      {
        kind: "retired",
        since: "1.0.0",
        primitive: "button",
        param: "shape",
        value: "round",
        replacement: button.shape,
      },
      {
        kind: "param-retired",
        since: "1.0.0",
        primitive: "button",
        param: "old",
        replacement: null,
      },
    ],
  });
  expect(result).toMatchObject({
    ok: true,
    value: {
      theme: { recipes: { button } },
      replaced: [{ to: "button" }, { to: "shape" }, { to: button.shape }, { to: null }],
    },
  });
});
it("reports visual misses per mode and form and honours transparency preferences", () => {
  const bad = {
    ...t,
    form: { ...t.form, phone: { textSize: 12 } },
    tokens: {
      ...t.tokens,
      color: { ...t.tokens.color, pin: { light: { bg: "#ffffff", fg: "#ffffff" } } },
    },
  };
  expect(checkTheme(bad)).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ kind: "contrast", mode: "light" }),
      expect.objectContaining({ kind: "field-text-floor", form: "phone" }),
    ]),
  );
  expect(parseTheme(bad, "lenient")).toMatchObject({
    ok: true,
    value: { issues: checkTheme(bad) },
  });
  expect(
    resolveTheme(t, "light", "phone", { increasedContrast: true, reducedTransparency: false })
      .material.surfaces.bar,
  ).toBe("solid");
});
it("boots before paint, even with blocked storage, and confines text to its context", () => {
  const attack = '"></script></style><script>';
  const doc = defineTheme({ ...t, id: attack, brand: { initial: "P", name: attack } });
  expect(projectWeb(doc, { scope: ":host" }).css).toContain(":host(");
  const { headHtml } = firstPaint(
    doc,
    { theme: attack, mode: "system" },
    { storageKey: attack, fonts: [attack] },
  );
  expect(headHtml.match(/<script>/gu)).toHaveLength(1);
  const boot = headHtml.split("<script>")[1]?.split("</script>")[0] ?? "";
  for (const mode of ["light", "dark"] as const) {
    const dataset = {};
    runInNewContext(boot, {
      document: { documentElement: { dataset } },
      localStorage: {
        getItem() {
          if (mode === "dark") throw new Error("blocked");
          return JSON.stringify({ theme: attack, mode });
        },
      },
      matchMedia: (q: string) => ({ matches: q.includes("dark") }),
    });
    expect(dataset).toEqual({ theme: attack, mode, form: "phone", pointer: "fine" });
    expect(
      rootAttributes({ theme: attack, mode, form: "phone", pointer: "fine" })["data-mode"],
    ).toBe(mode);
  }
});
