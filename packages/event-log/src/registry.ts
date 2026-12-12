// The event-type registries: one per owner of a type prefix, the only stored-body parser, and the
// composed versionOf every store is given.
import type { Json } from "@keel-kit/base";
import {
  defineFailures,
  err,
  type FailureOf,
  type Failures,
  InvariantError,
  ok,
  type Result,
} from "@keel-kit/result";
import { z } from "zod";
import type { TypedBody } from "./types.ts";

/** Prefixes owned by keel packages: event-log owns `log.`; the others belong to their packages. */
export const RESERVED_PREFIXES: readonly ["log.", "ask.", "proposal.", "ui."] = [
  "log.",
  "ask.",
  "proposal.",
  "ui.",
];

export const StoredBodyFailures: Failures<{
  unknown_type: { type: string };
  unknown_version: { v: number };
  invalid: {};
}> = defineFailures({
  unknown_type: z.object({ type: z.string() }),
  unknown_version: z.object({ v: z.number() }),
  invalid: z.object({}),
});
export type StoredBodyFailure = FailureOf<typeof StoredBodyFailures>;

/** The union of the bodies a registry's schemas describe. */
export type Body<T extends Record<string, z.ZodType>> = { [K in keyof T]: z.infer<T[K]> }[keyof T];

export interface EventTypeRegistry<
  T extends Record<string, z.ZodType> = Record<string, z.ZodType>,
> {
  readonly prefix: string;
  readonly version: number;
  readonly types: T;
  /** Reads a stored body written at version v, upgrading it to the current version first. */
  parseStoredBody(body: unknown, v: number): Result<Body<T>, StoredBodyFailure>;
}

export interface EventTypesOptions<T extends Record<string, z.ZodType>> {
  /** "" for bare names without a dot; otherwise ends in ".". `log.` is event-log's own. */
  prefix: string;
  /** A whole number from 1; raise it whenever a schema changes. */
  version: number;
  /** Full type name -> schema of the whole body, `type` included. */
  types: T;
  /** upgrade[n] turns a body stored at version n into its version n + 1 form; a missing step keeps it. */
  upgrade?: Record<number, (body: Json) => Json>;
}

function isJson(v: unknown): v is Json {
  if (v === null || typeof v === "boolean" || typeof v === "string") return true;
  if (typeof v === "number") return Number.isFinite(v);
  if (Array.isArray(v)) return v.every((x: unknown) => isJson(x));
  if (typeof v !== "object") return false;
  return Object.values(v).every((x: unknown) => isJson(x));
}

function typeOf(body: unknown): string | undefined {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return undefined;
  const t: unknown = Reflect.get(body, "type");
  return typeof t === "string" ? t : undefined;
}

function build<T extends Record<string, z.ZodType>>(o: EventTypesOptions<T>): EventTypeRegistry<T> {
  const { prefix, version, types, upgrade } = o;
  if (prefix !== "" && !prefix.endsWith("."))
    throw new InvariantError(`event type prefix "${prefix}" must be "" or end in "."`);
  if (!Number.isSafeInteger(version) || version < 1)
    throw new InvariantError(`event type version ${version} must be a whole number from 1`);
  for (const name of Object.keys(types)) {
    const rest = name.slice(prefix.length);
    if (!name.startsWith(prefix) || rest.length === 0)
      throw new InvariantError(`event type "${name}" does not carry the prefix "${prefix}"`);
    if (prefix === "" && name.includes("."))
      throw new InvariantError(`event type "${name}" under the bare prefix contains a dot`);
  }
  for (const step of Object.keys(upgrade ?? {})) {
    const n = Number(step);
    if (!Number.isSafeInteger(n) || n < 1 || n >= version)
      throw new InvariantError(`upgrade step ${step} lies outside 1..${version - 1}`);
  }
  const schemas = new Map<string, z.ZodType>(Object.entries(types));
  const owns = (name: string): boolean =>
    prefix === "" ? !name.includes(".") : name.startsWith(prefix);
  return {
    prefix,
    version,
    types,
    parseStoredBody(body, v) {
      const stored = typeOf(body);
      if (stored === undefined) return err(StoredBodyFailures.make("invalid", "body has no type"));
      // A type outside the prefix is never this registry's. Inside it, an older body may carry a name
      // an upgrade step renames, so its type is judged only after the upgrade.
      if (!owns(stored) || (v === version && !schemas.has(stored)))
        return err(
          StoredBodyFailures.make("unknown_type", `type "${stored}" is not registered`, {
            type: stored,
          }),
        );
      if (!Number.isSafeInteger(v) || v < 1 || v > version)
        return err(
          StoredBodyFailures.make(
            "unknown_version",
            `version ${v} of "${stored}" is not readable: the registry reads 1..${version}`,
            { v },
          ),
        );
      let value: unknown = body;
      for (let n = v; n < version; n += 1) {
        const step = upgrade?.[n];
        if (step === undefined) continue;
        if (!isJson(value)) return err(StoredBodyFailures.make("invalid", "body is not JSON"));
        value = step(value);
      }
      const type = typeOf(value);
      const schema = type === undefined ? undefined : schemas.get(type);
      if (type === undefined || schema === undefined)
        return err(
          StoredBodyFailures.make(
            "unknown_type",
            `upgraded type "${type ?? ""}" is not registered`,
            {
              type: type ?? "",
            },
          ),
        );
      const parsed = schema.safeParse(value);
      if (!parsed.success || typeOf(parsed.data) !== type)
        return err(
          StoredBodyFailures.make(
            "invalid",
            `body of type "${type}" does not match its schema`,
            {},
            parsed.error,
          ),
        );
      // The schema registered under `type` produced this value, so it is one of the registry's bodies.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- parsed by the schema of `type`
      const out = parsed.data as Body<T>;
      return ok(out);
    },
  };
}

/** Declares the types one owner writes. Throws InvariantError for a malformed registry or `log.`. */
export function defineEventTypes<T extends Record<string, z.ZodType>>(
  o: EventTypesOptions<T>,
): EventTypeRegistry<T> {
  if (o.prefix === "log.")
    throw new InvariantError('the prefix "log." belongs to event-log; choose another');
  return build(o);
}

/** The tombstone type a remove writes. */
export const TOMBSTONE_TYPE = "log.removed";

const logTypes: {
  "log.removed": z.ZodObject<{ type: z.ZodLiteral<"log.removed">; key: z.ZodString }>;
} = {
  "log.removed": z.object({ type: z.literal("log.removed"), key: z.string() }),
};

/** event-log's own registry, always part of composeVersionOf. */
export const logEventTypes: EventTypeRegistry<typeof logTypes> = build({
  prefix: "log.",
  version: 1,
  types: logTypes,
});

/** The body of a tombstone. */
export interface TombstoneBody {
  type: "log.removed";
  key: string;
}

/**
 * True for a tombstone body. Reads and live frames carry tombstones beside the log's own bodies, and the
 * body type parameter does not name them: check every body with this before switching on its type.
 */
export function isTombstone(body: unknown): body is TombstoneBody {
  return typeOf(body) === TOMBSTONE_TYPE;
}

/** The tombstone written when a key is removed. */
export function tombstone(key: string): TombstoneBody {
  return { type: TOMBSTONE_TYPE, key };
}

/**
 * What composeVersionOf reads of a registry. Every EventTypeRegistry is one; the registry type itself is
 * invariant in its schemas, so the composition takes this wider shape.
 */
export interface RegisteredTypes {
  readonly prefix: string;
  readonly version: number;
  readonly types: Readonly<Record<string, z.ZodType>>;
}

function overlaps(a: RegisteredTypes, b: RegisteredTypes): string | undefined {
  if (
    a.prefix !== "" &&
    b.prefix !== "" &&
    (a.prefix.startsWith(b.prefix) || b.prefix.startsWith(a.prefix))
  )
    return `prefixes "${a.prefix}" and "${b.prefix}" overlap`;
  const names = new Set(Object.keys(a.types));
  for (const name of Object.keys(b.types))
    if (names.has(name)) return `type "${name}" is registered twice`;
  return undefined;
}

/**
 * The versionOf every store is given: the version of the registry that owns a body's type. Includes
 * event-log's own `log.` registry. Throws InvariantError on any overlap, and the returned function
 * throws InvariantError for an unregistered type.
 */
export function composeVersionOf(...r: RegisteredTypes[]): (body: TypedBody) => number {
  const all: RegisteredTypes[] = [logEventTypes];
  for (const reg of r) if (!all.includes(reg)) all.push(reg);
  for (let i = 0; i < all.length; i += 1)
    for (let j = i + 1; j < all.length; j += 1) {
      const a = all[i];
      const b = all[j];
      const clash = a !== undefined && b !== undefined ? overlaps(a, b) : undefined;
      if (clash !== undefined) throw new InvariantError(`event type registries overlap: ${clash}`);
    }
  const versions = new Map<string, number>();
  for (const reg of all) for (const name of Object.keys(reg.types)) versions.set(name, reg.version);
  return (body) => {
    const v = versions.get(body.type);
    if (v === undefined) throw new InvariantError(`event type "${body.type}" is not registered`);
    return v;
  };
}
