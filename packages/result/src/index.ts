import { z } from "zod";
import { invariant, isInvariantError } from "./invariant.ts";

// ---- Result ---------------------------------------------------------------------------------

/** What every failure carries. `cause` stays in memory and never reaches the wire. */
export interface FailureBase<K extends string = string> {
  readonly kind: K;
  readonly message: string;
  readonly cause?: unknown;
}
export interface Ok<T> {
  readonly ok: true;
  readonly value: T;
}
export interface Err<E> {
  readonly ok: false;
  readonly error: E;
}
/** An expected outcome. E has no default: every Result names its failure set. */
export type Result<T, E extends FailureBase> = Ok<T> | Err<E>;

export function ok<T>(value: T): Ok<T>;
export function ok(): Ok<void>;
export function ok<T>(value?: T): Ok<T | undefined> {
  return { ok: true, value };
}
export function err<E extends FailureBase>(error: E): Err<E> {
  return { ok: false, error };
}

// ---- Failure sets ---------------------------------------------------------------------------

/** Keys a payload may not use: every failure already has them. */
export type ReservedKey = "kind" | "message" | "cause";
/** kind -> payload type (the fields beyond kind, message and cause). The parameter of Failures. */
export type PayloadMap = { readonly [kind: string]: object };
/** kind -> payload schema. The argument of defineFailures. */
export type FailureDefs = Readonly<Record<string, z.ZodObject>>;
/** The payload map a set of definitions produces. */
export type PayloadsOf<D extends FailureDefs> = { -readonly [K in keyof D]: Known<z.output<D[K]>> };
/** zod infers z.object({}) as Record<string, never>; in an intersection that would turn kind into never. */
type Known<O> = string extends keyof O ? {} : O;

type Flat<T> = { [K in keyof T]: T[K] } & {};

/** One in-memory failure of kind K: kind, message, an optional cause, and K's payload. */
export type FailureIn<P extends PayloadMap, K extends keyof P & string> = K extends unknown
  ? Flat<{ readonly kind: K; readonly message: string; readonly cause?: unknown } & Readonly<P[K]>>
  : never;

/** The serialisable form of a failure: no cause. A union discriminated on kind. */
export type WireFailure<P extends PayloadMap> = {
  [K in keyof P & string]: Flat<{ readonly kind: K; readonly message: string } & Readonly<P[K]>>;
}[keyof P & string];

/** Data may be left out when the payload is empty or all optional; the cause always comes last. */
export type MakeArgs<T> = {} extends T ? [data?: T, cause?: unknown] : [data: T, cause?: unknown];

/**
 * A declared failure set. Invariant in P, so an annotation `Failures<{...}>` that disagrees with the
 * schemas passed to defineFailures, in either direction, fails to compile.
 */
export interface Failures<in out P extends PayloadMap> {
  readonly kinds: readonly (keyof P & string)[];
  /** The strict wire schema, discriminated on kind. It has no cause field: toWire omits it. */
  readonly schema: z.ZodType<WireFailure<P>>;
  make<K extends keyof P & string>(
    kind: K,
    message: string,
    ...rest: MakeArgs<P[K]>
  ): FailureIn<P, K>;
  /** A shape check against the kind's schema, never instanceof; a cause is allowed. */
  is(value: unknown): value is FailureIn<P, keyof P & string>;
  /**
   * Kind, message and the declared payload fields, each read through its schema, so an undeclared nested key
   * is left out; never the cause.
   */
  toWire(failure: FailureIn<P, keyof P & string>): WireFailure<P>;
}

/** The union of a set's failures: `export type XFailure = FailureOf<typeof XFailures>`. */
export type FailureOf<F> = F extends Failures<infer P> ? FailureIn<P, keyof P & string> : never;

/** The reserved keys any schema of D uses; never when there are none. */
type ReservedIn<D> = {
  [K in keyof D]: D[K] extends z.ZodObject<infer S> ? Extract<keyof S, ReservedKey> : never;
}[keyof D];
/** Turns a reserved payload key into a compile error at the defineFailures call. */
type NoReservedKeys<D> = [ReservedIn<D>] extends [never]
  ? unknown
  : { readonly "payload keys kind, message and cause are reserved": ReservedIn<D> };

const RESERVED: ReadonlySet<string> = new Set<ReservedKey>(["kind", "message", "cause"]);

/**
 * Declares a failure set from one z.object payload schema per kind. A reserved payload key, or a
 * set without kinds, is a bug in the declaration and throws an InvariantError.
 */
export function defineFailures<const D extends FailureDefs>(
  defs: D & NoReservedKeys<D>,
): Failures<PayloadsOf<D>> {
  type P = PayloadsOf<D>;
  const kinds = Object.keys(defs);
  invariant(kinds.length > 0, "defineFailures needs at least one kind");
  const wire: z.ZodObject[] = [];
  const memory = new Map<string, z.ZodObject>();
  for (const kind of kinds) {
    const def = defs[kind];
    invariant(def !== undefined, `missing definition for failure kind ${kind}`);
    for (const key of Object.keys(def.shape)) {
      invariant(!RESERVED.has(key), `failure kind ${kind} uses the reserved payload key ${key}`);
    }
    const head = { kind: z.literal(kind), message: z.string() };
    wire.push(z.strictObject({ ...def.shape, ...head }));
    memory.set(kind, z.looseObject({ ...def.shape, ...head }));
  }
  const [first, ...others] = wire;
  invariant(first !== undefined, "defineFailures needs at least one kind");
  // The union is assembled from a runtime record, so zod cannot infer WireFailure<P>: widen once, narrow once.
  const union: z.ZodType = z.discriminatedUnion("kind", [first, ...others]);
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the one widening cast, see above
  const schema = union as z.ZodType<WireFailure<P>>;
  return {
    kinds,
    schema,
    make(kind, message, ...rest) {
      const [data, cause] = rest;
      // The compiler checks these; plain JavaScript does not, and a misplaced argument would
      // otherwise build a failure that every wire schema rejects, far from the call.
      invariant(
        memory.has(kind),
        `Failures.make: unknown failure kind ${JSON.stringify(kind)}; this set declares ${kinds.join(", ")}`,
      );
      invariant(
        typeof message === "string",
        `Failures.make(${JSON.stringify(kind)}, message, data?, cause?): message must be a string, got ${describeArg(message)}; the payload goes third`,
      );
      invariant(
        data === undefined || (typeof data === "object" && data !== null && !Array.isArray(data)),
        `Failures.make(${JSON.stringify(kind)}, message, data?, cause?): data must be an object, got ${describeArg(data)}`,
      );
      const failure: Record<string, unknown> = { ...data, kind, message };
      if (cause !== undefined) failure["cause"] = cause;
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- built from the checked arguments
      return failure as FailureIn<P, typeof kind>;
    },
    is(value): value is FailureIn<P, keyof P & string> {
      if (typeof value !== "object" || value === null) return false;
      const kind: unknown = Reflect.get(value, "kind");
      if (typeof kind !== "string") return false;
      const shape = memory.get(kind);
      return shape !== undefined && shape.safeParse(value).success;
    },
    toWire(failure) {
      const def = defs[failure.kind];
      invariant(def !== undefined, `unknown failure kind ${failure.kind}`);
      const out: Record<string, unknown> = { kind: failure.kind, message: failure.message };
      for (const [key, field] of Object.entries(def.shape)) {
        const value: unknown = Reflect.get(failure, key);
        if (value === undefined) continue;
        // Read through the declared schema, so a nested key the schema does not declare (a holder's token
        // in a hand-made failure) stays in memory, as the cause does. A value the schema refuses goes as it
        // is, and the wire schema refuses it on arrival.
        const read = field.safeParse(value);
        out[key] = read.success ? read.data : value;
      }
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the declared fields of a checked failure
      return out as WireFailure<P>;
    },
  };
}

/** Names the type of a misplaced argument in an InvariantError message, without its contents. */
function describeArg(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "an array";
  return typeof value === "object" ? "an object" : typeof value;
}

/** The strict wire schema of a Result: `resultSchema(valueSchema, XFailures.schema)`. */
export function resultSchema<T extends z.ZodType, E extends z.ZodType>(
  value: T,
  error: E,
): z.ZodType<Ok<z.output<T>> | Err<z.output<E>>> {
  // zod cannot resolve its output mapping for a generic T: widen once, narrow once.
  const union: z.ZodType = z.discriminatedUnion("ok", [
    z.strictObject({ ok: z.literal(true), value }),
    z.strictObject({ ok: z.literal(false), error }),
  ]);
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the one widening cast, see above
  return union as z.ZodType<Ok<z.output<T>> | Err<z.output<E>>>;
}

/**
 * Runs fn and turns what it throws into a failure through toFailure. An InvariantError is a bug, so
 * it is rethrown; a toFailure that throws makes the returned promise reject.
 */
export async function attempt<T, E extends FailureBase>(
  fn: () => Promise<T>,
  toFailure: (thrown: unknown) => E,
): Promise<Result<T, E>> {
  try {
    return ok(await fn());
  } catch (thrown) {
    if (isInvariantError(thrown)) throw thrown;
    return err(toFailure(thrown));
  }
}

// ---- Bugs -----------------------------------------------------------------------------------

export { assertNever, InvariantError, invariant, isInvariantError } from "./invariant.ts";
