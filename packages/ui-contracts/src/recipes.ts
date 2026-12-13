// Recipe parameters: the closed, enum-valued choices a theme makes per primitive. A renderer stamps them as
// `data-<param>` attributes and styles only those, so a new look is a new theme document, never a fork of a
// component. The values are one literal table; the params type, the zod schemas and the attributes are
// derived from it. A fact a token, a material or a vocabulary pick already owns is never a recipe param.

import { SWIPE_ACTION_SHAPES } from "@keel-kit/motion/layout";
import { InvariantError } from "@keel-kit/result/invariant";
import { SHAPE_ROLES } from "@keel-kit/tokens";
import { z } from "zod";
import { deepFreeze } from "./frozen.ts";
import { PRIMITIVE_IDS, type PrimitiveId } from "./primitives.ts";

/** Every recipe param and its closed values, per primitive. Persisted: a removed value needs a RECIPE_CHANGES entry. */
export const RECIPE_VALUES = {
  text: {},
  icon: {},
  stack: {},
  inline: {},
  grid: {},
  inset: {},
  page: {},
  divider: {},
  press: {},
  button: { shape: ["capsule", "rounded"] },
  link: {},
  field: { fill: ["filled", "outline"] },
  form: {},
  switch: { width: ["wide", "compact"], onColor: ["accent", "success", "ink"] },
  checkbox: {},
  segmented: { thumb: ["raised", "flat", "underline"] },
  chip: { shape: ["pill", "rounded", "square"], selectedStyle: ["fill", "outline", "ink"] },
  search: { shape: ["pill", "rounded", "square"] },
  list: {},
  row: {
    // oxlint-disable-next-line typescript/no-unnecessary-type-assertion -- isolatedDeclarations needs the written type
    action: SWIPE_ACTION_SHAPES as typeof SWIPE_ACTION_SHAPES,
    // oxlint-disable-next-line typescript/no-unnecessary-type-assertion -- isolatedDeclarations needs the written type
    lift: SHAPE_ROLES as typeof SHAPE_ROLES,
    separator: ["text", "gutter", "none"],
  },
  section: { group: ["inset", "bleed"] },
  card: { ground: ["border", "fill"] },
  "key-value": {},
  stat: {},
  notice: { style: ["strip", "capsule"] },
  "live-region": {},
  "empty-state": {},
  progress: {},
  badge: { shape: ["dot", "pill", "square"] },
  // oxlint-disable-next-line typescript/no-unnecessary-type-assertion -- isolatedDeclarations needs the written type
  tag: { radius: SHAPE_ROLES as typeof SHAPE_ROLES },
  "status-mark": { glyph: ["icon", "code", "mark"], word: ["caption", "badge"] },
  swatch: {},
  avatar: { shape: ["circle", "rounded", "square"] },
  image: {},
  sheet: {},
  menu: {},
  popover: {},
  peek: {},
  drawer: {},
  bar: {},
  toolbar: {},
  message: { bubble: ["bubble", "quote", "gutter-label"] },
  composer: { send: ["circle", "square", "text"] },
  decision: { frame: ["attention", "border"] },
  code: { background: ["plain", "tinted"], gutterFace: ["sans", "mono"] },
  "virtual-list": {},
  "document-frame": {},
  table: {},
  tabs: {},
  key: {},
  sash: {},
  "file-drop": {},
} as const;

/** The table is total over the primitive ids and every param is a non-empty closed list. */
RECIPE_VALUES satisfies {
  readonly [P in PrimitiveId]: Readonly<Record<string, readonly [string, ...string[]]>>;
};

type Values = typeof RECIPE_VALUES;

/** One primitive's recipe params, each a closed literal union. */
export type RecipeParams = {
  readonly [P in PrimitiveId]: {
    readonly [K in keyof Values[P]]: Values[P][K] extends readonly string[]
      ? Values[P][K][number]
      : never;
  };
};

/** The param names of one primitive. */
export type RecipeParam<P extends PrimitiveId> = keyof Values[P] & string;

/** The zod shape of one primitive's recipe: a closed enum per param. */
export type RecipeShape<P extends PrimitiveId> = {
  -readonly [K in keyof Values[P]]: Values[P][K] extends readonly string[]
    ? z.ZodEnum<{ [E in Values[P][K][number]]: E }>
    : never;
};

/** A strict object schema per primitive: an unknown param or value fails. */
export type RecipeSchemas = {
  readonly [P in PrimitiveId]: z.ZodObject<RecipeShape<P>, z.core.$strict>;
};

function buildSchemas(): RecipeSchemas {
  const out: Record<string, z.ZodType> = {};
  for (const id of PRIMITIVE_IDS) {
    const params: Readonly<Record<string, readonly string[]>> = RECIPE_VALUES[id];
    const shape: Record<string, z.ZodType> = {};
    for (const [param, values] of Object.entries(params)) {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the table holds non-empty lists (checked above)
      shape[param] = z.enum(values as [string, ...string[]]);
    }
    out[id] = z.strictObject(shape);
  }
  // The table is frozen, so no caller can swap a primitive's schema for every other reader. The schemas inside
  // are zod's own objects, which define their methods on first use: freezing one breaks it.
  Object.freeze(out);
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- one strict enum object per row of RECIPE_VALUES
  return out as unknown as RecipeSchemas;
}

/**
 * The recipe schemas, built from RECIPE_VALUES. Theme composes them into the ThemeDocument schema. The table is
 * frozen; a schema in it is a zod schema, not frozen because zod caches on it: derive a new one (`.extend()`,
 * `.partial()`), never change one in place.
 */
export const RECIPE_SCHEMAS: RecipeSchemas = buildSchemas();

/**
 * Names a recipe param may never take: they would collide with the root attributes (`data-theme`,
 * `data-mode`, `data-form`, `data-pointer`) or the contract attributes a renderer stamps itself.
 * A param also never shares its name with one of its primitive's states or its variant axis.
 */
export const RESERVED_RECIPE_PARAMS = [
  "theme",
  "mode",
  "form",
  "pointer",
  "state",
  "variant",
  "size",
  "kind",
  "role",
  "tier",
  "primitive",
  "part",
] as const;

/**
 * The data attribute a param is stamped as, in kebab case: `selectedStyle` becomes `data-selected-style`, and an
 * acronym stays one word, so `URLShape` becomes `data-url-shape` and `iconSVG` `data-icon-svg`.
 */
export function recipeAttributeName(param: string): `data-${string}` {
  const kebab = param
    .replaceAll(/([a-z0-9])([A-Z])/g, "$1-$2")
    .replaceAll(/([A-Z]+)([A-Z][a-z])/g, "$1-$2")
    .toLowerCase();
  return `data-${kebab}`;
}

/** The two presets every theme starts from: rounded controls and capsules, or square controls and hairlines. */
export const RECIPE_PRESETS: { readonly rounded: RecipeParams; readonly ledger: RecipeParams } = {
  rounded: {
    text: {},
    icon: {},
    stack: {},
    inline: {},
    grid: {},
    inset: {},
    page: {},
    divider: {},
    press: {},
    button: { shape: "capsule" },
    link: {},
    field: { fill: "filled" },
    form: {},
    switch: { width: "wide", onColor: "accent" },
    checkbox: {},
    segmented: { thumb: "raised" },
    chip: { shape: "pill", selectedStyle: "fill" },
    search: { shape: "pill" },
    list: {},
    row: { action: "circle", lift: "row", separator: "text" },
    section: { group: "inset" },
    card: { ground: "fill" },
    "key-value": {},
    stat: {},
    notice: { style: "capsule" },
    "live-region": {},
    "empty-state": {},
    progress: {},
    badge: { shape: "pill" },
    tag: { radius: "pill" },
    "status-mark": { glyph: "icon", word: "caption" },
    swatch: {},
    avatar: { shape: "circle" },
    image: {},
    sheet: {},
    menu: {},
    popover: {},
    peek: {},
    drawer: {},
    bar: {},
    toolbar: {},
    message: { bubble: "bubble" },
    composer: { send: "circle" },
    decision: { frame: "attention" },
    code: { background: "plain", gutterFace: "mono" },
    "virtual-list": {},
    "document-frame": {},
    table: {},
    tabs: {},
    key: {},
    sash: {},
    "file-drop": {},
  },
  ledger: {
    text: {},
    icon: {},
    stack: {},
    inline: {},
    grid: {},
    inset: {},
    page: {},
    divider: {},
    press: {},
    button: { shape: "rounded" },
    link: {},
    field: { fill: "filled" },
    form: {},
    switch: { width: "compact", onColor: "accent" },
    checkbox: {},
    segmented: { thumb: "flat" },
    chip: { shape: "square", selectedStyle: "ink" },
    search: { shape: "rounded" },
    list: {},
    row: { action: "pad", lift: "row", separator: "gutter" },
    section: { group: "bleed" },
    card: { ground: "border" },
    "key-value": {},
    stat: {},
    notice: { style: "strip" },
    "live-region": {},
    "empty-state": {},
    progress: {},
    badge: { shape: "square" },
    tag: { radius: "inline" },
    "status-mark": { glyph: "code", word: "badge" },
    swatch: {},
    avatar: { shape: "rounded" },
    image: {},
    sheet: {},
    menu: {},
    popover: {},
    peek: {},
    drawer: {},
    bar: {},
    toolbar: {},
    message: { bubble: "gutter-label" },
    composer: { send: "square" },
    decision: { frame: "attention" },
    code: { background: "plain", gutterFace: "mono" },
    "virtual-list": {},
    "document-frame": {},
    table: {},
    tabs: {},
    key: {},
    sash: {},
    "file-drop": {},
  },
};

/**
 * One change to the recipe table between published versions of this package. Primitive and param names are
 * plain strings, because an entry outlives the id or param it retires.
 */
export type RecipeChange =
  | {
      /** The ui-contracts version that made the change (semver). */
      readonly since: string;
      readonly primitive: string;
      readonly param: string;
      readonly kind: "added";
      readonly value: string;
    }
  | {
      readonly since: string;
      readonly primitive: string;
      readonly param: string;
      readonly kind: "retired";
      readonly value: string;
      /** The value a stored document is moved to: current then, or retired later in turn. */
      readonly replacement: string;
    }
  | {
      readonly since: string;
      readonly primitive: string;
      readonly kind: "param-retired";
      readonly param: string;
      /**
       * The param its value moves to, keeping the value (which value changes under that param then map), or
       * null: the param is dropped and a stored value of it is left out.
       */
      readonly replacement: string | null;
    }
  | {
      readonly since: string;
      readonly kind: "primitive-retired";
      readonly primitive: string;
      /** The primitive its recipe moves to, or null: the recipe is dropped. */
      readonly replacement: string | null;
    };

/**
 * Every recipe change since the first published version, oldest first. A retired value, param or primitive
 * names what replaces it, or says it is dropped, so a stored theme never falls back silently. Empty until a
 * version is published.
 */
export const RECIPE_CHANGES: readonly RecipeChange[] = [];

/** The recipe table a change log is read against: per primitive, each param's current values. */
export type RecipeValueTable = Readonly<
  Record<string, Readonly<Record<string, readonly string[]>>>
>;

/** A change log and the current table it leads to. The functions below default to this package's own. */
export interface RecipeLog {
  /** Oldest first. */
  readonly changes: readonly RecipeChange[];
  readonly values: RecipeValueTable;
}

const OWN_LOG: RecipeLog = { changes: RECIPE_CHANGES, values: RECIPE_VALUES };

/** The fields each kind of RecipeChange carries, and whether its replacement may be null (a drop). */
const CHANGE_FIELDS: ReadonlyMap<
  string,
  { readonly fields: readonly string[]; readonly drop: boolean }
> = new Map([
  ["added", { fields: ["since", "primitive", "param", "value"], drop: false }],
  ["retired", { fields: ["since", "primitive", "param", "value", "replacement"], drop: false }],
  ["param-retired", { fields: ["since", "primitive", "param", "replacement"], drop: true }],
  ["primitive-retired", { fields: ["since", "primitive", "replacement"], drop: true }],
]);

/**
 * Throws InvariantError on a log entry that is not a RecipeChange: an unknown kind, or a field its kind needs
 * missing or not a string (a replacement may be null only where it drops). The message names the entry and the
 * shape its kind takes, so `{ to: ... }` in place of `replacement` reads as the mistake it is.
 */
function checkChanges(changes: readonly RecipeChange[]): void {
  if (!Array.isArray(changes))
    throw new InvariantError("recipe change log: changes must be a list of RecipeChange entries");
  for (const [i, c] of changes.entries()) {
    const kind: unknown = typeof c === "object" && c !== null ? Reflect.get(c, "kind") : undefined;
    const spec = typeof kind === "string" ? CHANGE_FIELDS.get(kind) : undefined;
    if (spec === undefined)
      throw new InvariantError(
        `recipe change log: entry ${i} has kind ${JSON.stringify(kind) ?? String(kind)}; it is one of ${[...CHANGE_FIELDS.keys()].join(", ")}`,
      );
    for (const field of spec.fields) {
      const value: unknown = Reflect.get(c, field);
      const ok =
        typeof value === "string" || (field === "replacement" && spec.drop && value === null);
      if (!ok)
        throw new InvariantError(
          `recipe change log: entry ${i} (${String(kind)}) has ${field} ${JSON.stringify(value) ?? String(value)}; a ${String(kind)} entry is { ${spec.fields.join(", ")} }${spec.drop ? " with replacement a string or null" : ""}, all strings`,
        );
    }
  }
}

function paramsOf(
  values: RecipeValueTable,
  id: string,
): Readonly<Record<string, readonly string[]>> | undefined {
  return Object.hasOwn(values, id) ? values[id] : undefined;
}

function valuesIn(
  values: RecipeValueTable,
  id: string,
  param: string,
): readonly string[] | undefined {
  const params = paramsOf(values, id);
  return params !== undefined && Object.hasOwn(params, param) ? params[param] : undefined;
}

/**
 * Follows a chain of renames from `from` to a current name. Each step reads only the changes after the one
 * that led to it, and a name re-added later (`isCurrent`) stops the walk. Returns undefined when `from` is
 * current or never retired, null when the chain ends in a drop, and throws InvariantError when it loops or
 * ends at a name that is neither current nor retired.
 */
function follow(
  what: string,
  from: string,
  isCurrent: (name: string) => boolean,
  retirement: (c: RecipeChange, name: string) => { readonly to: string | null } | undefined,
  changes: readonly RecipeChange[],
): string | null | undefined {
  if (isCurrent(from)) return undefined;
  let name = from;
  let at = 0;
  const seen = new Set<string>([from]);
  for (;;) {
    let step: { readonly to: string | null } | undefined;
    for (let i = at; i < changes.length; i += 1) {
      const c = changes[i];
      if (c === undefined) continue;
      const found = retirement(c, name);
      if (found !== undefined) {
        step = found;
        at = i + 1;
        break;
      }
    }
    if (step === undefined) {
      if (name === from) return undefined;
      throw new InvariantError(
        `recipe change log for ${what} leaves ${JSON.stringify(name)} neither current nor retired`,
      );
    }
    if (step.to === null || isCurrent(step.to)) return step.to;
    if (seen.has(step.to))
      throw new InvariantError(`recipe change cycle for ${what} at ${JSON.stringify(step.to)}`);
    seen.add(step.to);
    name = step.to;
  }
}

/** The changes after the last time `added` says a value came back, so an older retirement no longer applies. */
function sinceReadded(
  changes: readonly RecipeChange[],
  id: string,
  param: string,
  value: string,
): readonly RecipeChange[] {
  let last = -1;
  for (const [i, c] of changes.entries()) {
    if (c.kind === "added" && c.primitive === id && c.param === param && c.value === value)
      last = i;
  }
  return changes.slice(last + 1);
}

/**
 * The current value a retired one moves to, following later retirements in log order; undefined when the
 * value is current (also after it was retired and added back) or was never retired. Theme's lenient parse
 * reads it. A log that loops, leaves a value neither current nor retired, or holds an entry that is not a
 * RecipeChange (a `to` where it takes `replacement`), throws InvariantError.
 */
export function recipeReplacement(
  id: string,
  param: string,
  value: string,
  log: RecipeLog = OWN_LOG,
): string | undefined {
  checkChanges(log.changes);
  const current = valuesIn(log.values, id, param) ?? [];
  const found = follow(
    `${id}.${param}`,
    value,
    (v) => current.includes(v),
    (c, v) =>
      c.kind === "retired" && c.primitive === id && c.param === param && c.value === v
        ? { to: c.replacement }
        : undefined,
    sinceReadded(log.changes, id, param, value),
  );
  return found ?? undefined;
}

/**
 * Where a retired param of a primitive went: the current param that takes its value, null when it was dropped,
 * undefined when it is current or was never retired.
 */
export function recipeParamReplacement(
  id: string,
  param: string,
  log: RecipeLog = OWN_LOG,
): string | null | undefined {
  checkChanges(log.changes);
  const params = paramsOf(log.values, id) ?? {};
  return follow(
    `${id} params`,
    param,
    (p) => Object.hasOwn(params, p),
    (c, p) =>
      c.kind === "param-retired" && c.primitive === id && c.param === p
        ? { to: c.replacement }
        : undefined,
    log.changes,
  );
}

/**
 * Where a retired primitive's recipe went: the current primitive that takes it, null when it was dropped,
 * undefined when the id is current or was never retired.
 */
export function recipePrimitiveReplacement(
  id: string,
  log: RecipeLog = OWN_LOG,
): string | null | undefined {
  checkChanges(log.changes);
  return follow(
    "primitives",
    id,
    (p) => Object.hasOwn(log.values, p),
    (c, p) =>
      c.kind === "primitive-retired" && c.primitive === p ? { to: c.replacement } : undefined,
    log.changes,
  );
}

/**
 * The `data-*` attributes a renderer stamps for one primitive's recipe params, in table order:
 * `{ "data-action": "pad", ... }`. An unknown, missing or out-of-set param from an untyped caller throws
 * InvariantError and is never written.
 */
export function recipeAttributes<P extends PrimitiveId>(
  id: P,
  p: RecipeParams[P],
): Readonly<Record<`data-${string}`, string>> {
  if (!Object.hasOwn(RECIPE_VALUES, id))
    throw new InvariantError(`recipeAttributes: unknown primitive ${JSON.stringify(id)}`);
  if (typeof p !== "object" || p === null) {
    throw new InvariantError(`recipeAttributes: recipe params of ${id} must be an object`);
  }
  const given: Readonly<Record<string, unknown>> = p;
  const params: Readonly<Record<string, readonly string[]>> = RECIPE_VALUES[id];
  for (const key of Object.keys(given)) {
    if (!Object.hasOwn(params, key))
      throw new InvariantError(`recipeAttributes: unknown recipe param ${id}.${key}`);
  }
  const out: Record<`data-${string}`, string> = {};
  for (const [param, values] of Object.entries(params)) {
    const value = given[param];
    if (typeof value !== "string" || !values.includes(value)) {
      throw new InvariantError(
        `recipe param ${id}.${param} is ${JSON.stringify(value)}; expected one of ${values.join(", ")}`,
      );
    }
    out[recipeAttributeName(param)] = value;
  }
  return Object.freeze(out);
}

/** Whether a value is one of a param's current values; false for an unknown primitive or param. */
export function isRecipeValue(id: string, param: string, value: string): boolean {
  return valuesIn(RECIPE_VALUES, id, param)?.includes(value) ?? false;
}

deepFreeze(RECIPE_VALUES, [SWIPE_ACTION_SHAPES, SHAPE_ROLES]);
deepFreeze(RESERVED_RECIPE_PARAMS, [SWIPE_ACTION_SHAPES, SHAPE_ROLES]);
deepFreeze(RECIPE_PRESETS, [SWIPE_ACTION_SHAPES, SHAPE_ROLES]);
deepFreeze(RECIPE_CHANGES, [SWIPE_ACTION_SHAPES, SHAPE_ROLES]);
