// The declaration vocabulary: one variable (envVar), an all-or-none group (envGroup), a choice of groups
// (envOneOf), and InferEnv, the type a loaded declaration has.

import { InvariantError } from "@keel-kit/result/invariant";
import type { z } from "zod";
import { hasAsyncStep, parseGuarded } from "./parse.ts";
import { RUNTIME_MODES, type RuntimeMode, type Secret } from "./secret.ts";

export interface VarMeta<T> {
  /** One sentence for .env.example and the secret manifest. */
  description: string;
  /** The value .env.example shows. Never shown for a secret. */
  example?: string;
  /** Used when the variable is unset and not required in the current mode. A secret takes none. */
  default?: T;
  /** Wrapped in Secret, listed in the manifest, and also accepted as a file named by `<NAME>_FILE`. */
  secret?: boolean;
  /**
   * The modes in which an unset variable is a problem. Without it: every mode, unless a default or a schema
   * that declares the unset case (see schemaCoversUnset) covers it, then none.
   */
  requiredIn?: readonly RuntimeMode[];
}

/**
 * One declared variable. `S` is true for a secret and `O` true when the loaded value may be undefined;
 * envVar works both out from the meta it is given, so InferEnv can type the value.
 */
export interface VarSpec<T = unknown, S extends boolean = boolean, O extends boolean = boolean> {
  readonly kind: "var";
  readonly schema: z.ZodType<T>;
  readonly meta: VarMeta<T>;
  readonly secret: S;
  readonly optional: O;
  /** The modes in which an unset variable is a problem, resolved from the meta. */
  readonly requiredIn: readonly RuntimeMode[];
}

/** Variables by key; the env name of each is the contract prefix plus its key. */
export type VarRecord = { readonly [key: string]: VarSpec };

export interface VarGroup<S extends VarRecord = VarRecord> {
  readonly kind: "group";
  /** A label for messages and .env.example, unique within a contract. */
  readonly group: string;
  /** The key of an on/off variable that turns the group on; without it any set member does. */
  readonly switch?: string;
  readonly vars: S;
}

/** Groups by key; the key is the `which` of a loaded envOneOf. */
export type GroupRecord = { readonly [key: string]: VarGroup };

export interface OneOf<G extends GroupRecord = GroupRecord, R extends boolean = boolean> {
  readonly kind: "oneOf";
  /** A label for messages and the `name` of its problems, unique within a contract. */
  readonly name: string;
  readonly groups: G;
  readonly required: R;
}

export type EnvEntry = VarSpec | VarGroup | OneOf;
/** What defineEnv takes: variables, groups and choices by the key their value has. */
export type EnvShape = { readonly [key: string]: EnvEntry };

type SecretOf<M> = M extends { secret: true }
  ? true
  : M extends { secret: false }
    ? false
    : "secret" extends keyof M
      ? boolean
      : false;

type OptionalOf<M> = M extends { default: unknown }
  ? false
  : "default" extends keyof M
    ? boolean
    : M extends { requiredIn: infer R extends readonly RuntimeMode[] }
      ? RuntimeMode extends R[number]
        ? false
        : true
      : "requiredIn" extends keyof M
        ? boolean
        : false;

/** A secret wraps what is set; a secret whose schema is optional stays undefined while unset. */
type SecretValue<T> = Secret<Exclude<T, undefined>> | (undefined extends T ? undefined : never);

type VarValue<V> =
  V extends VarSpec<infer T, infer S, infer O>
    ? (S extends true ? SecretValue<T> : T) | (O extends true ? undefined : never)
    : never;

type GroupValues<S extends VarRecord> = { readonly [K in keyof S]: VarValue<S[K]> };

type OneOfValue<G extends GroupRecord> = {
  [K in keyof G & string]: { readonly which: K; readonly values: GroupValues<G[K]["vars"]> };
}[keyof G & string];

type EntryValue<E> = E extends VarSpec
  ? VarValue<E>
  : E extends VarGroup<infer S>
    ? GroupValues<S> | undefined
    : E extends OneOf<infer G, infer R>
      ? OneOfValue<G> | (R extends true ? never : undefined)
      : never;

/**
 * The loaded values of a shape: `Secret<T>` for a secret, `T | undefined` for a variable that may stay
 * unset in some mode, the members or undefined for a group, and `{ which, values }` for an envOneOf,
 * undefined too unless it is required.
 */
export type InferEnv<S extends EnvShape> = { readonly [K in keyof S]: EntryValue<S[K]> };

/**
 * Whether a schema declares that its variable may be unset: the first step to see the input is
 * `.optional()`, `.nullish()`, `.default()`, `.prefault()` or `.catch()`, looked for through pipes,
 * `.nullable()`, `.readonly()`, `z.lazy()` and the options of a union. A schema that merely accepts
 * undefined when parsing (`z.coerce.string()` gives "undefined", `z.coerce.boolean()` false, `z.any()`)
 * declares nothing, and neither does a transform: it takes any input, so `z.preprocess(fn, z.string())`
 * stays required. `z.preprocess(fn, z.string()).optional()` declares it, and fn never sees the unset case.
 */
export function schemaCoversUnset(schema: z.core.$ZodType): boolean {
  return declaresUnset(schema, new Set());
}

const isSchema = (v: unknown): v is z.core.$ZodType =>
  typeof v === "object" && v !== null && "_zod" in v;

function declaresUnset(node: unknown, seen: Set<unknown>): boolean {
  if (!isSchema(node) || seen.has(node)) return false;
  seen.add(node);
  const def = node._zod.def;
  const at = (key: string): boolean => declaresUnset(Reflect.get(def, key), seen);
  switch (def.type) {
    case "optional":
    case "default":
    case "prefault":
    case "catch":
      return true;
    case "nullable":
    case "readonly":
      return at("innerType");
    case "pipe":
      return at("in");
    case "lazy":
      return declaresUnset(lazyInner(node), seen);
    case "union": {
      const options: unknown = Reflect.get(def, "options");
      return Array.isArray(options) && options.some((o) => declaresUnset(o, seen));
    }
    default:
      return false;
  }
}

/** A lazy schema's inner schema; its getter is the app's code, so a throw reads as none. */
function lazyInner(schema: z.core.$ZodType): unknown {
  try {
    return Reflect.get(schema._zod, "innerType");
  } catch {
    return undefined;
  }
}

/** Declares one variable from its schema, which parses the env string, and its metadata. */
export function envVar<T, const M extends VarMeta<T> = VarMeta<T>>(
  schema: z.ZodType<T>,
  meta: M,
): VarSpec<T, SecretOf<M>, OptionalOf<M>>;
export function envVar<T>(schema: z.ZodType<T>, meta: VarMeta<T>): VarSpec<T> {
  const secret = meta.secret === true;
  if (meta.description.trim() === "") throw new InvariantError("envVar: a description is required");
  if (secret && meta.default !== undefined)
    throw new InvariantError("envVar: a secret takes no default; a default lives in source code");
  if (hasAsyncStep(schema))
    throw new InvariantError(
      `envVar: the schema of "${meta.description}" has an async transform, refinement or preprocess; env schemas must be synchronous`,
    );
  const schemaCovers = schemaCoversUnset(schema);
  // An optional secret stays undefined while unset; a schema that puts a value in its place is a default.
  // The schema is the app's code: a throw here means it makes no value of undefined, and load says so.
  if (secret && schemaCovers) {
    const unset = parseGuarded(schema, undefined);
    if (unset.state === "async")
      throw new InvariantError(
        `envVar: the schema of "${meta.description}" returned a promise; env schemas must be synchronous`,
      );
    if (unset.state === "parsed" && unset.result.success && unset.result.data !== undefined)
      throw new InvariantError(
        "envVar: a secret takes no default, not even from its schema; use .optional() or requiredIn",
      );
  }
  const coversUnset = meta.default !== undefined || schemaCovers;
  const requiredIn = meta.requiredIn ?? (coversUnset ? [] : RUNTIME_MODES);
  const optional = !coversUnset && RUNTIME_MODES.some((m) => !requiredIn.includes(m));
  return Object.freeze({
    kind: "var",
    schema,
    meta: Object.freeze({ ...meta }),
    secret,
    optional,
    requiredIn: Object.freeze(RUNTIME_MODES.filter((m) => requiredIn.includes(m))),
  });
}

/** All-or-none group, optionally behind a switch var; a stray member while off is a problem. */
export function envGroup<const S extends VarRecord>(g: {
  group: string;
  switch?: string;
  vars: S;
}): VarGroup<S> {
  if (g.group.trim() === "") throw new InvariantError("envGroup: a group label is required");
  if (Object.keys(g.vars).length === 0)
    throw new InvariantError(`envGroup ${g.group}: a group needs at least one variable`);
  if (g.switch !== undefined && Object.hasOwn(g.vars, g.switch))
    throw new InvariantError(`envGroup ${g.group}: the switch ${g.switch} is also a member`);
  return Object.freeze({
    kind: "group",
    group: g.group,
    ...(g.switch === undefined ? {} : { switch: g.switch }),
    vars: Object.freeze({ ...g.vars }),
  });
}

/** Exactly one (at most one when required is false) of several groups. */
export function envOneOf<const G extends GroupRecord, const R extends boolean>(o: {
  name: string;
  groups: G;
  required: R;
}): OneOf<G, R> {
  if (o.name.trim() === "") throw new InvariantError("envOneOf: a name is required");
  if (Object.keys(o.groups).length === 0)
    throw new InvariantError(`envOneOf ${o.name}: at least one group is required`);
  return Object.freeze({
    kind: "oneOf",
    name: o.name,
    groups: Object.freeze({ ...o.groups }),
    required: o.required,
  });
}
