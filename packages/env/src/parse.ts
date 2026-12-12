// Running an app's zod schema, which is the app's own code: a transform, refinement or preprocess may throw,
// and one may return a promise that zod's synchronous parse cannot wait for. Every place env runs a schema
// goes through here, and so does the refusal of an async schema when it is declared.

import type { z } from "zod";

/** What running a schema on one input came to. */
export type Parsed =
  | { readonly state: "parsed"; readonly result: z.ZodSafeParseResult<unknown> }
  | { readonly state: "threw" }
  | { readonly state: "async" };

const THREW: Parsed = { state: "threw" };
const ASYNC: Parsed = { state: "async" };

const ignore = (): void => undefined;

/** The ordinary `instanceof`, which the watch below must not call through itself. */
const ordinaryInstanceOf: unknown = Reflect.get(Function.prototype, Symbol.hasInstance);

function isPromise(v: unknown): v is Promise<unknown> {
  return (
    typeof ordinaryInstanceOf === "function" &&
    Reflect.apply(ordinaryInstanceOf, Promise, [v]) === true
  );
}

/**
 * zod's synchronous parse, which never throws and leaves no promise behind. A throw is caught and dropped
 * whole: its message may quote the value (JSON.parse does). When a transform or check hands zod a promise,
 * zod throws and drops that promise, which then rejects unobserved and Node prints its error, the value
 * included. zod tests every such result with `instanceof Promise`, so while the parse runs that test also
 * collects the promise, and each one collected is observed before this returns.
 */
export function parseGuarded(schema: z.ZodType, input: unknown): Parsed {
  const seen: Promise<unknown>[] = [];
  const stop = watchPromises(seen);
  try {
    const result = schema.safeParse(input);
    if (result.success && isPromise(result.data)) {
      seen.push(result.data);
      return ASYNC;
    }
    return { state: "parsed", result };
  } catch (thrown) {
    return seen.length > 0 || isZodAsyncError(thrown) ? ASYNC : THREW;
  } finally {
    stop();
    for (const p of seen) p.then(ignore, ignore);
  }
}

/**
 * Collects every promise that `instanceof Promise` is asked about until the returned function is called.
 * The parse is synchronous, so nothing else runs while the test is replaced. Where Promise cannot be
 * changed (frozen intrinsics), nothing is collected and zod's own async error still marks the schema async.
 */
function watchPromises(seen: Promise<unknown>[]): () => void {
  const own = Object.getOwnPropertyDescriptor(Promise, Symbol.hasInstance);
  const previous: unknown = own === undefined ? ordinaryInstanceOf : own.value;
  if (typeof previous !== "function") return ignore;
  const watch = (v: unknown): boolean => {
    if (isPromise(v)) seen.push(v);
    return Reflect.apply(previous, Promise, [v]) === true;
  };
  try {
    Object.defineProperty(Promise, Symbol.hasInstance, { value: watch, configurable: true });
  } catch {
    return ignore;
  }
  return () => {
    if (own === undefined) Reflect.deleteProperty(Promise, Symbol.hasInstance);
    else Object.defineProperty(Promise, Symbol.hasInstance, own);
  };
}

function isZodAsyncError(thrown: unknown): boolean {
  return thrown instanceof Error && thrown.constructor.name === "$ZodAsyncError";
}

/** The message of a variable whose schema threw. The thrown error itself is never kept. */
export const threwMessage = (name: string): string =>
  `${name} is invalid: its schema threw instead of returning an issue (report a bad value with ctx.addIssue)`;

/** The message of a variable whose schema returned a promise; the conformance kit recognises it. */
export const asyncMessage = (name: string): string =>
  `${name} is invalid: its schema returned a promise; env schemas must be synchronous`;

// ---- Declaring ----

const isObject = (v: unknown): v is object => typeof v === "object" && v !== null;

const isAsyncFunction = (v: unknown): boolean =>
  typeof v === "function" && Object.prototype.toString.call(v) === "[object AsyncFunction]";

/** Reads a getter that runs zod's or the app's code; a throw reads as nothing. */
function guardedGet(target: object, key: string): unknown {
  try {
    return Reflect.get(target, key);
  } catch {
    return undefined;
  }
}

/**
 * Whether a schema holds a function declared `async` anywhere: a transform, refinement, preprocess, check,
 * custom test or catch. Such a schema can never be parsed synchronously, so envVar refuses it. A plain
 * function that returns a promise cannot be told apart before it runs; parseGuarded catches that one.
 */
export function hasAsyncStep(schema: z.core.$ZodType): boolean {
  return walk(schema, new Set());
}

function walk(node: unknown, seen: Set<object>): boolean {
  if (isAsyncFunction(node)) return true;
  if (!isObject(node) || seen.has(node)) return false;
  seen.add(node);
  if (Array.isArray(node)) return node.some((n) => walk(n, seen));
  const internals: unknown = Reflect.get(node, "_zod");
  if (isObject(internals)) {
    // A schema or a check: what it does lives in its def, a `.check()` function on the check itself, and a
    // lazy schema's inner schema behind a getter. superRefine wraps its function, so only running finds it.
    const def: unknown = Reflect.get(internals, "def");
    if (walk(def, seen) || isAsyncFunction(Reflect.get(internals, "check"))) return true;
    return isObject(def) && Reflect.get(def, "type") === "lazy"
      ? walk(guardedGet(internals, "innerType"), seen)
      : false;
  }
  const proto: unknown = Object.getPrototypeOf(node);
  if (proto !== Object.prototype && proto !== null) return false;
  for (const [key, d] of Object.entries(Object.getOwnPropertyDescriptors(node))) {
    // Data only: a getter such as a default's may run the app's code. An object's shape is zod's own.
    const v = "value" in d ? d.value : key === "shape" ? guardedGet(node, key) : undefined;
    if (walk(v, seen)) return true;
  }
  return false;
}
