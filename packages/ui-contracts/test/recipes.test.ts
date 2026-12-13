import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { compareSnapshot, snapshotFlags } from "@keel-kit/guards/snapshot";
import { InvariantError } from "@keel-kit/result/invariant";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  CONTRACTS,
  isRecipeValue,
  PRIMITIVE_IDS,
  RECIPE_CHANGES,
  RECIPE_PRESETS,
  RECIPE_SCHEMAS,
  RECIPE_VALUES,
  RESERVED_RECIPE_PARAMS,
  type RecipeChange,
  type RecipeLog,
  type RecipeParams,
  type RecipeValueTable,
  recipeAttributeName,
  recipeAttributes,
  recipeParamReplacement,
  recipePrimitiveReplacement,
  recipeReplacement,
} from "../src/index.ts";

const valuesOf = (
  id: (typeof PRIMITIVE_IDS)[number],
): Readonly<Record<string, readonly string[]>> => RECIPE_VALUES[id];

describe("RECIPE_VALUES", () => {
  it("has a row for every primitive and no other", () => {
    expect(Object.keys(RECIPE_VALUES)).toEqual([...PRIMITIVE_IDS]);
  });

  it.each(PRIMITIVE_IDS)(
    "%s: params are camel case, not reserved, and no state or axis name",
    (id) => {
      const contract = CONTRACTS[id];
      const states: readonly string[] = contract.states;
      for (const [param, values] of Object.entries(valuesOf(id))) {
        expect(param).toMatch(/^[a-z]+([A-Z][a-z]+)*$/);
        expect(RESERVED_RECIPE_PARAMS).not.toContain(param);
        expect(states).not.toContain(param);
        expect(param).not.toBe(contract.axis);
        expect(values.length).toBeGreaterThan(0);
        expect(new Set(values).size).toBe(values.length);
      }
    },
  );
});

describe("RECIPE_SCHEMAS", () => {
  it.each(["rounded", "ledger"] as const)("parses the %s preset strictly", (name) => {
    for (const id of PRIMITIVE_IDS) {
      expect(RECIPE_SCHEMAS[id].safeParse(RECIPE_PRESETS[name][id]).success).toBe(true);
    }
  });

  it.each([
    ["an unknown param", "button", { shape: "capsule", glow: "on" }],
    ["an unknown value", "button", { shape: "blob" }],
    ["a missing param", "row", { action: "pad", lift: "row" }],
  ] as const)("refuses %s", (_name, id, value) => {
    expect(RECIPE_SCHEMAS[id].safeParse(value).success).toBe(false);
  });

  it("exposes each param as a closed enum for theme to compose", () => {
    expect(RECIPE_SCHEMAS.row.shape.action.options).toEqual(["circle", "capsule", "pad"]);
  });
});

describe("recipeAttributes", () => {
  it("stamps every param as a kebab data attribute, in table order", () => {
    expect(recipeAttributes("chip", { shape: "pill", selectedStyle: "ink" })).toEqual({
      "data-shape": "pill",
      "data-selected-style": "ink",
    });
    expect(Object.keys(recipeAttributes("row", RECIPE_PRESETS.ledger.row))).toEqual([
      "data-action",
      "data-lift",
      "data-separator",
    ]);
    expect(recipeAttributes("sheet", {})).toEqual({});
    expect(recipeAttributeName("onColor")).toBe("data-on-color");
    expect(recipeAttributeName("URLShape")).toBe("data-url-shape");
    expect(recipeAttributeName("iconSVG")).toBe("data-icon-svg");
    expect(recipeAttributeName("Shape")).toBe("data-shape");
    expect(recipeAttributeName("shape")).toBe("data-shape");
  });

  it.each([
    [
      "an unknown param",
      "button",
      { shape: "capsule", style: "x" },
      /unknown recipe param button.style/,
    ],
    [
      "a value out of the set",
      "button",
      { shape: '"><script>' },
      /expected one of capsule, rounded/,
    ],
    ["a missing param", "switch", { width: "wide" }, /switch.onColor is undefined/],
    ["no object", "button", null, /must be an object/],
    ["an unknown primitive", "slider", {}, /unknown primitive "slider"/],
  ])("throws on %s from an untyped caller", (_name, id, params, message) => {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- hostile input from an untyped caller
    const call = (): unknown => recipeAttributes(id as "button", params as RecipeParams["button"]);
    expect(call).toThrow(InvariantError);
    expect(call).toThrow(message);
  });
});

/** Problems of a change log against the table it leads to: every retirement must land on a current name. */
function logProblems(log: RecipeLog): string[] {
  const problems: string[] = [];
  for (const c of log.changes) {
    if (c.kind === "primitive-retired") {
      const to = recipePrimitiveReplacement(c.primitive, log);
      if (to !== null && (to === undefined || !Object.hasOwn(log.values, to)))
        problems.push(`primitive ${c.primitive} -> ${String(to)}`);
      continue;
    }
    const params = Object.hasOwn(log.values, c.primitive) ? log.values[c.primitive] : undefined;
    if (params === undefined) continue; // the primitive itself is retired
    if (c.kind === "param-retired") {
      const to = recipeParamReplacement(c.primitive, c.param, log);
      if (to !== null && (to === undefined || !Object.hasOwn(params, to)))
        problems.push(`param ${c.primitive}.${c.param} -> ${String(to)}`);
      continue;
    }
    if (c.kind !== "retired" || !Object.hasOwn(params, c.param)) continue;
    const now = recipeReplacement(c.primitive, c.param, c.value, log);
    const current = params[c.param] ?? [];
    if (current.includes(c.value)) continue; // added back later
    if (now === undefined || !current.includes(now))
      problems.push(`${c.primitive}.${c.param}=${c.value} -> ${String(now)}`);
  }
  return problems;
}

/** A semver's major, minor and patch. */
function versionKey(v: string): number[] {
  return v.split(/[.+-]/).slice(0, 3).map(Number);
}

/** Whether a log is oldest first by its semver `since`. */
function inOrder(changes: readonly RecipeChange[]): boolean {
  return changes.every((c, i) => {
    const before = changes[i - 1];
    if (before === undefined) return true;
    const [a, b] = [versionKey(before.since), versionKey(c.since)];
    for (let k = 0; k < 3; k += 1) {
      if ((a[k] ?? 0) !== (b[k] ?? 0)) return (a[k] ?? 0) < (b[k] ?? 0);
    }
    return true;
  });
}

describe("isRecipeValue", () => {
  it.each([
    ["button", "shape", "capsule", true],
    ["button", "shape", "blob", false],
    ["nope", "shape", "capsule", false],
    ["toString", "shape", "capsule", false],
    ["button", "constructor", "capsule", false],
  ])("%s.%s=%s is %s", (id, param, value, want) => {
    expect(isRecipeValue(id, param, value)).toBe(want);
  });
});

describe("RECIPE_CHANGES", () => {
  const values: RecipeLog["values"] = {
    badge: { shape: ["pill", "square"], tone: ["soft"] },
    button: { shape: ["capsule"] },
    chip: { look: ["fill", "outline"] },
  };
  const changes: readonly RecipeChange[] = [
    {
      since: "1.1.0",
      primitive: "button",
      param: "shape",
      kind: "retired",
      value: "capsule",
      replacement: "rounded",
    },
    { since: "1.2.0", primitive: "button", param: "shape", kind: "added", value: "capsule" },
    {
      since: "1.2.0",
      primitive: "button",
      param: "shape",
      kind: "retired",
      value: "rounded",
      replacement: "capsule",
    },
    {
      since: "2.0.0",
      primitive: "badge",
      param: "shape",
      kind: "retired",
      value: "blob",
      replacement: "dot",
    },
    {
      since: "3.0.0",
      primitive: "badge",
      param: "shape",
      kind: "retired",
      value: "dot",
      replacement: "pill",
    },
    { since: "3.1.0", primitive: "badge", kind: "param-retired", param: "glow", replacement: null },
    {
      since: "3.2.0",
      primitive: "chip",
      kind: "param-retired",
      param: "style",
      replacement: "look",
    },
    { since: "4.0.0", kind: "primitive-retired", primitive: "pill-button", replacement: "button" },
    { since: "4.0.0", kind: "primitive-retired", primitive: "ribbon", replacement: null },
  ];
  const log: RecipeLog = { changes, values };

  it("follows a value through later retirements to its current replacement", () => {
    expect(recipeReplacement("badge", "shape", "blob", log)).toBe("pill");
    expect(recipeReplacement("badge", "shape", "dot", log)).toBe("pill");
    expect(recipeReplacement("badge", "shape", "square", log)).toBeUndefined();
    expect(recipeReplacement("badge", "shape", "never-was", log)).toBeUndefined();
  });

  it("keeps a value that was retired and added back, and moves its replacement back to it", () => {
    expect(recipeReplacement("button", "shape", "capsule", log)).toBeUndefined();
    expect(recipeReplacement("button", "shape", "rounded", log)).toBe("capsule");
  });

  it("names where a retired param or primitive went, or that it was dropped", () => {
    expect(recipeParamReplacement("chip", "style", log)).toBe("look");
    expect(recipeParamReplacement("badge", "glow", log)).toBeNull();
    expect(recipeParamReplacement("badge", "shape", log)).toBeUndefined();
    expect(recipePrimitiveReplacement("pill-button", log)).toBe("button");
    expect(recipePrimitiveReplacement("ribbon", log)).toBeNull();
    expect(recipePrimitiveReplacement("badge", log)).toBeUndefined();
  });

  it.each([
    [
      "a cycle",
      [
        {
          since: "1.0.0",
          primitive: "badge",
          param: "shape",
          kind: "retired",
          value: "a",
          replacement: "b",
        },
        {
          since: "1.1.0",
          primitive: "badge",
          param: "shape",
          kind: "retired",
          value: "b",
          replacement: "a",
        },
        {
          since: "1.2.0",
          primitive: "badge",
          param: "shape",
          kind: "retired",
          value: "a",
          replacement: "b",
        },
      ],
      /cycle/,
    ],
    [
      "a chain that ends nowhere",
      [
        {
          since: "1.0.0",
          primitive: "badge",
          param: "shape",
          kind: "retired",
          value: "a",
          replacement: "b",
        },
      ],
      /neither current nor retired/,
    ],
    [
      "an entry that names its replacement `to`",
      [
        {
          since: "1.0.0",
          primitive: "badge",
          param: "shape",
          kind: "retired",
          value: "a",
          to: "b",
        },
      ],
      /entry 0 \(retired\) has replacement undefined; a retired entry is \{ since, primitive, param, value, replacement \}/,
    ],
    [
      "an entry of an unknown kind",
      [{ since: "1.0.0", primitive: "badge", param: "shape", kind: "renamed", value: "a" }],
      /entry 0 has kind "renamed"; it is one of added, retired, param-retired, primitive-retired/,
    ],
    [
      "a value retirement that drops its value",
      [
        {
          since: "1.0.0",
          primitive: "badge",
          param: "shape",
          kind: "retired",
          value: "a",
          replacement: null,
        },
      ],
      /entry 0 \(retired\) has replacement null/,
    ],
  ] as const)("refuses %s", (_name, bad, message) => {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a log written by hand, as an untyped caller passes it
    const handLog = bad as unknown as readonly RecipeChange[];
    const call = (): unknown =>
      recipeReplacement("badge", "shape", "a", { changes: handLog, values });
    expect(call).toThrow(InvariantError);
    expect(call).toThrow(message);
  });

  it("lands every retirement on a current name, in this log and in the package's", () => {
    expect.hasAssertions();
    expect(logProblems(log)).toEqual([]);
    expect(logProblems({ changes: RECIPE_CHANGES, values: RECIPE_VALUES })).toEqual([]);
    expect([inOrder(changes), inOrder(RECIPE_CHANGES)]).toEqual([true, true]);
  });

  it("finds a bad replacement in a log", () => {
    const bad: RecipeLog = {
      values,
      changes: [
        { since: "1.0.0", kind: "primitive-retired", primitive: "old", replacement: "missing" },
        { since: "1.0.0", primitive: "chip", kind: "param-retired", param: "x", replacement: "y" },
      ],
    };
    expect(() => logProblems(bad)).toThrow(/neither current nor retired/);
  });

  it("covers every value, param and primitive removed since the last published values", () => {
    const path = fileURLToPath(new URL("snapshots/recipe-values.snap", import.meta.url));
    const published = z
      .record(z.string(), z.record(z.string(), z.array(z.string())))
      .parse(JSON.parse(readFileSync(path, "utf8")));
    expect(uncovered(published, { changes: RECIPE_CHANGES, values: RECIPE_VALUES })).toEqual([]);
    const result = compareSnapshot({
      path,
      actual: `${JSON.stringify(RECIPE_VALUES, null, 2)}\n`,
      ...snapshotFlags(process.env),
    });
    expect(result.ok ? "" : result.error.message).toBe("");
  });

  it("asks for an entry for each removed value, param and primitive", () => {
    const published = {
      badge: { shape: ["blob", "pill"], glow: ["on"] },
      chip: { style: ["fill"] },
      ribbon: { fold: ["up"] },
      gone: { any: ["x"] },
      button: { shape: ["lost"] },
    };
    expect(uncovered(published, log)).toEqual(["gone", "button.shape=lost"]);
  });
});

/**
 * What a published table holds that the current one lacks without a log entry: a primitive with no
 * primitive-retired entry, a param with no param-retired entry, a value with no retired entry under its param
 * (or under the param it moved to).
 */
function uncovered(published: RecipeValueTable, log: RecipeLog): string[] {
  const out: string[] = [];
  for (const [id, params] of Object.entries(published)) {
    if (!Object.hasOwn(log.values, id)) {
      if (recipePrimitiveReplacement(id, log) === undefined) out.push(id);
      continue;
    }
    const now = log.values[id] ?? {};
    for (const [param, list] of Object.entries(params)) {
      const moved = Object.hasOwn(now, param) ? param : recipeParamReplacement(id, param, log);
      if (moved === undefined) {
        out.push(`${id}.${param}`);
        continue;
      }
      if (moved === null) continue;
      const current = now[moved] ?? [];
      for (const value of list) {
        if (current.includes(value)) continue;
        if (recipeReplacement(id, moved, value, log) === undefined)
          out.push(`${id}.${moved}=${value}`);
      }
    }
  }
  return out;
}
