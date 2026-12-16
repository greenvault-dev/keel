import { err, ok, type Result } from "@keel-kit/result";
import {
  type RecipeLog,
  recipeParamReplacement,
  recipePrimitiveReplacement,
  recipeReplacement,
} from "@keel-kit/ui-contracts";
import {
  type Parsed,
  type Replacement,
  THEME_VERSION,
  type Theme,
  ThemeDocumentSchema,
  type ThemeFailure,
  ThemeFailures,
  type ThemeIssue,
} from "./document.ts";
import { inspect } from "./resolve.ts";

function record(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}
function invalid(issues: ThemeIssue[]): Result<never, ThemeFailure> {
  return err(
    ThemeFailures.make("invalid", issues.map((i) => i.path + " " + i.message).join(", "), {
      issues,
    }),
  );
}

/** Legacy popovers always used an opaque background. Preserve all other values for validation. */
export function migrateTheme(
  doc: unknown,
): Result<{ doc: unknown; applied: readonly number[] }, ThemeFailure> {
  const version = record(doc) ? doc.version : undefined;
  if (typeof version !== "number" || !Number.isFinite(version))
    return invalid([
      { kind: "schema", path: "version", message: "Expected a numeric theme version" },
    ]);
  if (version === 1) {
    if (!record(doc) || !record(doc.material) || !record(doc.material.surfaces))
      return invalid([
        { kind: "schema", path: "material.surfaces", message: "Expected a surface table" },
      ]);
    if ("chart" in doc || "popover" in doc.material.surfaces)
      return invalid([
        {
          kind: "schema",
          path: "version",
          message: "Chart and popover settings require a version two document",
        },
      ]);
    return ok({
      doc: {
        ...doc,
        version: THEME_VERSION,
        material: { ...doc.material, surfaces: { ...doc.material.surfaces, popover: "solid" } },
      },
      applied: [1],
    });
  }
  if (version !== THEME_VERSION)
    return err(
      ThemeFailures.make("unknown-version", `Unknown theme version ${version}`, { version }),
    );
  return ok({ doc, applied: [] });
}

function repair(doc: unknown, replaced: Replacement[], log?: RecipeLog): unknown {
  if (!record(doc) || !record(doc.recipes)) return doc;
  function rename(path: string, from: string, to: string | null | undefined): string | null {
    if (to === undefined) return from;
    replaced.push({ path, from, to });
    return to;
  }
  // Current keys win collisions with retired aliases, independently of JSON key order.
  const recipes = new Map<string, unknown>();
  for (const [old, recipe] of Object.entries(doc.recipes)) {
    const id = rename("recipes." + old, old, recipePrimitiveReplacement(old, log));
    if (id === null) continue;
    if (!record(recipe)) {
      if (id === old || !Object.hasOwn(doc.recipes, id)) recipes.set(id, recipe);
      continue;
    }
    const values = new Map<string, unknown>();
    for (const [key, value] of Object.entries(recipe)) {
      const param = rename(`recipes.${id}.${key}`, key, recipeParamReplacement(id, key, log));
      if (param === null) continue;
      const next =
        typeof value === "string"
          ? rename(`recipes.${id}.${param}`, value, recipeReplacement(id, param, value, log))
          : value;
      if (param === key || !Object.hasOwn(recipe, param)) values.set(param, next);
    }
    if (id === old || !Object.hasOwn(doc.recipes, id)) recipes.set(id, Object.fromEntries(values));
  }
  return { ...doc, recipes: Object.fromEntries(recipes) };
}

function freeze(v: unknown): void {
  if (v && typeof v === "object") {
    for (const child of Object.values(v)) freeze(child);
    Object.freeze(v);
  }
}

export function parseWithLog(
  doc: unknown,
  mode: "strict" | "lenient",
  log?: RecipeLog,
): Result<Parsed<string>, ThemeFailure> {
  const migrated = migrateTheme(doc);
  if (!migrated.ok) return migrated;
  const replaced: Replacement[] = [];
  const input = migrated.value.doc;
  const result = ThemeDocumentSchema.safeParse(
    mode === "strict" ? input : repair(input, replaced, log),
  );
  if (!result.success)
    return invalid(
      result.error.issues.map((i) => ({
        kind: "schema",
        path: i.path.join("."),
        message: i.message,
      })),
    );
  const issues = inspect(result.data);
  if (issues.length && mode === "strict") return invalid(issues);
  freeze(result.data);
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- brand only a validated and frozen document.
  return ok({ theme: result.data as Theme, issues, replaced });
}

export function parseTheme(
  doc: unknown,
  mode: "strict" | "lenient",
): Result<Parsed<string>, ThemeFailure> {
  return parseWithLog(doc, mode);
}
export function checkTheme(doc: unknown): readonly ThemeIssue[] {
  const parsed = parseTheme(doc, "strict");
  if (parsed.ok) return parsed.value.issues;
  return parsed.error.kind === "invalid"
    ? parsed.error.issues
    : [{ kind: "schema", path: "version", message: parsed.error.message }];
}
