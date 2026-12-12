// Running an app's zod schema, which is the app's own code: a transform, refinement, preprocess or error
// function may throw, and one may return a promise that a synchronous parse cannot wait for. Every place env
// runs a schema goes through here, and so does the refusal of an async schema when it is declared.

import { z } from "zod";

/** zod's closed set of issue codes. A secret's message lists only these; any other code reads as custom. */
const ISSUE_CODES: Readonly<Record<z.core.$ZodIssueCode, true>> = {
  invalid_type: true,
  too_big: true,
  too_small: true,
  invalid_format: true,
  not_multiple_of: true,
  unrecognized_keys: true,
  invalid_union: true,
  invalid_key: true,
  invalid_element: true,
  invalid_value: true,
  custom: true,
} satisfies Record<z.core.$ZodIssueCode, true>;

export type IssueCode = z.core.$ZodIssueCode;

const isIssueCode = (code: unknown): code is IssueCode =>
  typeof code === "string" && Object.hasOwn(ISSUE_CODES, code);

const issueCode = (code: unknown): IssueCode => (isIssueCode(code) ? code : "custom");

/** What running a schema on one input came to. */
export type Parsed =
  | { readonly state: "ok"; readonly data: unknown }
  | {
      readonly state: "failed";
      /** The code of each issue, from zod's closed set. */
      readonly codes: readonly IssueCode[];
      /** An issue says the input as a whole has the wrong type: the schema takes another kind of input. */
      readonly wrongType: boolean;
      /** zod's message of each issue; empty unless asked for, and then the app's error functions ran. */
      readonly messages: readonly string[];
    }
  | { readonly state: "threw" }
  | { readonly state: "async" };

const THREW: Parsed = { state: "threw" };
const ASYNC: Parsed = { state: "async" };

const ignore = (): void => undefined;

/** A thenable met while parsing, with the `then` method read from it once. */
interface Met {
  readonly target: unknown;
  readonly thenMethod: unknown;
}

const promiseThen: unknown = Reflect.get(Promise.prototype, "then");

/** The ordinary `instanceof`, which the watch below must not call through itself. */
const ordinaryInstanceOf: unknown = Reflect.get(Function.prototype, Symbol.hasInstance);

function isPromise(v: unknown): v is Promise<unknown> {
  return (
    typeof ordinaryInstanceOf === "function" &&
    Reflect.apply(ordinaryInstanceOf, Promise, [v]) === true
  );
}

/**
 * A thenable with its `then`: an object or function, from any realm, with a callable `then`. Reading
 * `then` may run the app's code, so this is called only inside the guard.
 */
function thenable(v: unknown): Met | undefined {
  if ((typeof v !== "object" || v === null) && typeof v !== "function") return undefined;
  const then: unknown = Reflect.get(v, "then");
  return typeof then === "function" ? { target: v, thenMethod: then } : undefined;
}

/** Attaches a handler that ignores the outcome, so a rejection is never reported as unhandled. */
function observe(met: Met): void {
  try {
    if (typeof met.thenMethod === "function")
      Reflect.apply(met.thenMethod, met.target, [ignore, ignore]);
  } catch {
    // A thenable whose then throws has nothing left to observe.
  }
}

/**
 * Runs a schema on one input and never throws or leaves a promise behind. A throw is caught and dropped
 * whole: its message may quote the value (JSON.parse does). A thenable, from this realm or another, met as
 * the result, inside the parsed value or returned by an error function, makes the run `async` and is
 * observed before this returns. The parse runs in zod's async mode, so a promise a step returns comes back
 * chained into the result. Should zod still test one with `instanceof Promise` and drop it, that test also
 * collects it while the parse runs (where the runtime lets Promise be changed), so it is observed too.
 *
 * Error functions are the app's code too, and zod runs them whenever it turns an issue into a message: when
 * the messages are read, and inside a `.catch()` while parsing. While this runs, every error function the
 * schema holds and the global ones from `z.config()` are watched: a throw makes the run `threw`, a thenable
 * returned is collected and stands for no message. Without `messages` no message is made, which is how a
 * secret's parse goes, so its error functions run only inside a `.catch()`.
 */
export function parseGuarded(
  schema: z.core.$ZodType,
  input: unknown,
  o: { readonly messages: boolean },
): Parsed {
  const met: Met[] = [];
  const stopPromises = watchPromises(met);
  let stopMaps = ignore;
  try {
    stopMaps = watchErrorMaps(schema, met);
    return run(schema, input, o.messages, met);
  } catch (thrown) {
    return met.length > 0 || isZodAsyncError(thrown) || thrownThenable(thrown, met) ? ASYNC : THREW;
  } finally {
    stopMaps();
    stopPromises();
    for (const m of met) observe(m);
  }
}

function run(schema: z.core.$ZodType, input: unknown, messages: boolean, met: Met[]): Parsed {
  // What safeParse does, without building zod's lazy error, which would run the error functions after this
  // returns. In async mode zod hands back every promise a step returns, chained into the result, instead of
  // throwing and dropping it, so it is observed here without any help from the runtime.
  const out = schema._zod.run({ value: input, issues: [] }, { async: true });
  if (out instanceof Promise) {
    met.push({ target: out, thenMethod: promiseThen });
    return ASYNC;
  }
  // A thenable zod took for a value (another realm's promise, a hand-made one) sits in the value.
  if (holdsThenable(out.value, met, 0, new Set()) || met.length > 0) return ASYNC;
  const { issues } = out;
  if (issues.length === 0) return ok(out.value);
  const codes = issues.map((i) => issueCode(i.code));
  const wrongType = issues.some((i) => i.code === "invalid_type" && (i.path ?? []).length === 0);
  const config = z.core.config();
  const texts = messages
    ? issues.map((i) => z.core.util.finalizeIssue(i, undefined, config).message)
    : [];
  return met.length > 0 ? ASYNC : { state: "failed", codes, wrongType, messages: texts };
}

const ok = (data: unknown): Parsed => ({ state: "ok", data });

/**
 * How many levels below the parsed value the search for a thenable goes: the value is level 0, and a
 * thenable nested deeper than this is not looked for.
 */
export const THENABLE_SEARCH_DEPTH: number = 8;

/** The intrinsic accessors that tell a real Map or Set by its internal slot, without running the app's code. */
const sizeGetter = (proto: object): unknown =>
  Reflect.get(Object.getOwnPropertyDescriptor(proto, "size") ?? {}, "get");
const mapSize: unknown = sizeGetter(Map.prototype);
const setSize: unknown = sizeGetter(Set.prototype);
const mapForEach: unknown = Reflect.get(Map.prototype, "forEach");
const setForEach: unknown = Reflect.get(Set.prototype, "forEach");
const errorIsError: unknown = Reflect.get(Error, "isError");

/** Whether an intrinsic accessor accepts `v` as its receiver: it throws for anything without the slot. */
function hasSlot(getter: unknown, v: object): boolean {
  if (typeof getter !== "function") return false;
  try {
    Reflect.apply(getter, v, []);
    return true;
  } catch {
    return false;
  }
}

/** Whether `v` is an Error, told by its internal slot where the runtime can (a proxy is not one). */
function isError(v: object): boolean {
  if (typeof errorIsError === "function") return Reflect.apply(errorIsError, Error, [v]) === true;
  return (
    typeof ordinaryInstanceOf === "function" &&
    Reflect.apply(ordinaryInstanceOf, Error, [v]) === true
  );
}

/** The entries of a real Map (keys and values) or Set, read through the intrinsic forEach. */
function collectionEntries(v: object): unknown[] | undefined {
  const out: unknown[] = [];
  const push = (value: unknown, key: unknown): void => {
    out.push(key, value);
  };
  if (hasSlot(mapSize, v) && typeof mapForEach === "function") {
    Reflect.apply(mapForEach, v, [push]);
    return out;
  }
  if (hasSlot(setSize, v) && typeof setForEach === "function") {
    Reflect.apply(setForEach, v, [(value: unknown) => out.push(value)]);
    return out;
  }
  return undefined;
}

/**
 * Whether a parsed value holds a thenable. Looked at: the value itself, and down to THENABLE_SEARCH_DEPTH
 * levels, the entries of an array, a plain object (prototype Object.prototype or null) and an Error, by
 * string or symbol key, enumerable or not, and the keys and values of a Map and the members of a Set. A
 * getter is never run and a property is read only where it holds data; a Map or Set is read through the
 * built-in methods, so a subclass's own code does not run. Anything else the schema builds, a class
 * instance among them, is the app's and is not looked into.
 */
function holdsThenable(v: unknown, met: Met[], depth: number, seen: Set<object>): boolean {
  const pending = thenable(v);
  if (pending !== undefined) {
    met.push(pending);
    return true;
  }
  if (typeof v !== "object" || v === null || depth >= THENABLE_SEARCH_DEPTH || seen.has(v))
    return false;
  seen.add(v);
  const inner = (x: unknown): boolean => holdsThenable(x, met, depth + 1, seen);
  const entries = collectionEntries(v);
  if (entries !== undefined) return entries.some(inner);
  const proto: unknown = Object.getPrototypeOf(v);
  if (!Array.isArray(v) && proto !== Object.prototype && proto !== null && !isError(v))
    return false;
  // Data only: a getter is the app's code and not part of what the schema produced.
  return Reflect.ownKeys(v).some((key) => {
    const d = Object.getOwnPropertyDescriptor(v, key);
    return d !== undefined && "value" in d && inner(d.value);
  });
}

function thrownThenable(thrown: unknown, met: Met[]): boolean {
  try {
    const pending = thenable(thrown);
    if (pending !== undefined) met.push(pending);
    // A thrown promise is still a throw; it is only observed.
    return false;
  } catch {
    return false;
  }
}

/**
 * Puts a watch around every error function until the returned function is called: each `error` a definition
 * in the schema holds, and the global `customError` and `localeError`. A watched function that returns a
 * thenable has it collected and returns no message. The parse is synchronous, so nothing else meets the
 * watched functions. One that cannot be replaced (a frozen definition) is left as it is.
 */
function watchErrorMaps(schema: z.core.$ZodType, met: Met[]): () => void {
  const watch = (map: unknown) =>
    function watched(this: unknown, ...args: unknown[]): unknown {
      const out: unknown = typeof map === "function" ? Reflect.apply(map, this, args) : undefined;
      const pending = thenable(out);
      if (pending === undefined) return out;
      met.push(pending);
      return undefined;
    };
  const holders: { readonly holder: object; readonly key: string }[] = [];
  walkSchema(schema, (v, at) => {
    if (at !== undefined && at.key === "error" && typeof v === "function") holders.push(at);
    return false;
  });
  const config: object = z.core.config();
  for (const key of ["customError", "localeError"])
    if (typeof Reflect.get(config, key) === "function") holders.push({ holder: config, key });
  const restore: (() => void)[] = [];
  for (const { holder, key } of holders) {
    const own = Object.getOwnPropertyDescriptor(holder, key);
    const map: unknown = own?.value;
    if (own === undefined || typeof map !== "function") continue;
    if (!Reflect.defineProperty(holder, key, { ...own, value: watch(map) })) continue;
    restore.push(() => Reflect.defineProperty(holder, key, own));
  }
  return () => {
    for (const undo of restore.toReversed()) undo();
  };
}

/**
 * Collects every promise that `instanceof Promise` is asked about until the returned function is called.
 * The parse is synchronous, so nothing else runs while the test is replaced. Where Promise cannot be
 * changed (frozen intrinsics), nothing is collected and zod's own async error still marks the schema async.
 */
function watchPromises(met: Met[]): () => void {
  const own = Object.getOwnPropertyDescriptor(Promise, Symbol.hasInstance);
  const previous: unknown = own === undefined ? ordinaryInstanceOf : own.value;
  if (typeof previous !== "function" || typeof promiseThen !== "function") return ignore;
  const watch = (v: unknown): boolean => {
    if (isPromise(v)) met.push({ target: v, thenMethod: promiseThen });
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

/** Whether zod threw for a promise. The thrown value may be the app's, so asking it is guarded too. */
function isZodAsyncError(thrown: unknown): boolean {
  try {
    if (thrown instanceof z.core.$ZodAsyncError) return true;
    return thrown instanceof Error && thrown.constructor.name === "$ZodAsyncError";
  } catch {
    return false;
  }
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
 * custom test, catch or error function. Such a schema can never be parsed synchronously, so envVar refuses
 * it. A plain function that returns a promise cannot be told apart before it runs; parseGuarded catches it.
 */
export function hasAsyncStep(schema: z.core.$ZodType): boolean {
  return walkSchema(schema, isAsyncFunction);
}

/** Where a value sits: the plain object that holds it and its key there. */
interface Place {
  readonly holder: object;
  readonly key: string;
}

/**
 * Visits every value reachable through a schema's definitions, depth first, until `visit` returns true: the
 * definitions of the schema, its checks and inner schemas, a `.check()` function, and a lazy schema's inner
 * schema behind its getter. A value held by a plain object comes with its place.
 */
function walkSchema(
  schema: z.core.$ZodType,
  visit: (value: unknown, at: Place | undefined) => boolean,
): boolean {
  return walk(schema, undefined, visit, new Set());
}

function walk(
  node: unknown,
  at: Place | undefined,
  visit: (value: unknown, at: Place | undefined) => boolean,
  seen: Set<object>,
): boolean {
  if (visit(node, at)) return true;
  if (!isObject(node) || seen.has(node)) return false;
  seen.add(node);
  if (Array.isArray(node)) return node.some((n) => walk(n, undefined, visit, seen));
  const internals: unknown = Reflect.get(node, "_zod");
  if (isObject(internals)) {
    // A schema or a check: what it does lives in its def, a `.check()` function on the check itself, and a
    // lazy schema's inner schema behind a getter. superRefine wraps its function, so only running finds it.
    const def: unknown = Reflect.get(internals, "def");
    if (walk(def, undefined, visit, seen) || visit(Reflect.get(internals, "check"), undefined))
      return true;
    return isObject(def) && Reflect.get(def, "type") === "lazy"
      ? walk(guardedGet(internals, "innerType"), undefined, visit, seen)
      : false;
  }
  const proto: unknown = Object.getPrototypeOf(node);
  if (proto !== Object.prototype && proto !== null) return false;
  for (const [key, d] of Object.entries(Object.getOwnPropertyDescriptors(node))) {
    // Data only: a getter such as a default's may run the app's code. An object's shape is zod's own.
    const v = "value" in d ? d.value : key === "shape" ? guardedGet(node, key) : undefined;
    if (walk(v, { holder: node, key }, visit, seen)) return true;
  }
  return false;
}
