# @keel-kit/result

## Purpose

The error model of every keel package. An expected failure is a value, returned in a `Result`; a bug is an
`InvariantError`, thrown. Each package declares its failure kinds once, with a zod schema for each kind's
payload, and gets a typed constructor, a shape check and a wire form that never carries the cause. `./http`
holds `ErrorBody`, the only HTTP error envelope.

## Install

```sh
pnpm add @keel-kit/result zod
```

Pin exact versions in applications; inside keel, `@keel-kit/result` and `zod` are caret peers. Available once
keel's packages are published. Node 22.18 or newer.

| Entry | Platform | Imports |
|---|---|---|
| `@keel-kit/result` | neutral | `zod` (peer) |
| `@keel-kit/result/http` | neutral | `zod` (peer) |
| `@keel-kit/result/invariant` | neutral | nothing |

## API

```ts
interface FailureBase<K extends string = string> { readonly kind: K; readonly message: string; readonly cause?: unknown }
interface Ok<T> { readonly ok: true; readonly value: T }
interface Err<E> { readonly ok: false; readonly error: E }
type Result<T, E extends FailureBase> = Ok<T> | Err<E>;        // no default E
function ok<T>(value: T): Ok<T>; function ok(): Ok<void>;
function err<E extends FailureBase>(error: E): Err<E>;

type ReservedKey = "kind" | "message" | "cause";               // keys a payload may not use
type PayloadMap = { readonly [kind: string]: object };          // kind -> payload type
type FailureDefs = Readonly<Record<string, z.ZodObject>>;       // kind -> payload schema
type PayloadsOf<D extends FailureDefs>;                         // the payload map the schemas produce
type FailureIn<P extends PayloadMap, K extends keyof P & string>;  // { kind: K; message; cause? } & P[K]
type WireFailure<P extends PayloadMap>;                         // union of { kind; message } & P[kind]; no cause
interface Failures<in out P extends PayloadMap> {
  readonly kinds: readonly (keyof P & string)[];
  readonly schema: z.ZodType<WireFailure<P>>;                   // strict, discriminated on kind; no cause field
  make(kind, message, data?, cause?): FailureIn<P, typeof kind>;  // data required unless empty or all optional
  is(value: unknown): value is FailureIn<P, keyof P & string>;  // a shape check, never instanceof
  toWire(failure): WireFailure<P>;                              // kind, message, payload as declared; never the cause
}
function defineFailures<const D extends FailureDefs>(defs: D & NoReservedKeys<D>): Failures<PayloadsOf<D>>;
                                                                // NoReservedKeys: a reserved key is a compile error
type FailureOf<F>;                                              // the union of a set's failures
function resultSchema<T extends z.ZodType, E extends z.ZodType>(value: T, error: E): z.ZodType<Ok<z.output<T>> | Err<z.output<E>>>;
function attempt<T, E extends FailureBase>(fn: () => Promise<T>, toFailure: (thrown: unknown) => E): Promise<Result<T, E>>;

class InvariantError extends Error {
  readonly name: "InvariantError";
  constructor(message: string, options?: { readonly cause?: unknown });
}
function isInvariantError(e: unknown): e is InvariantError;
function invariant(condition: unknown, message: string): asserts condition;
function assertNever(value: never, context?: string): never;
// These four are also exported from @keel-kit/result/invariant, which imports nothing: a package whose
// code must not load zod throws the same error from there.

// @keel-kit/result/http
interface ErrorBody {
  readonly error: string;                                       // the failure kind
  readonly message?: string;
  readonly requestId?: string;
  readonly retryAfterSeconds?: number;                          // a whole number >= 0
  readonly field?: string;
}
const ErrorBody: z.ZodType<ErrorBody>;                          // strips unknown keys
interface ErrorBodyOptions { readonly requestId?: string }
function toErrorBody(failure: FailureBase, o?: ErrorBodyOptions): ErrorBody;
```

### Declaring failures

Each package declares its failures once, in this form, and nowhere else:

```ts
import { defineFailures, type FailureOf, type Failures } from "@keel-kit/result";
import { z } from "zod";

export const LockFailures: Failures<{
  contended: { holder?: { pid: number } };
  unusable: { path: string; errno: "EACCES" | "EROFS" | "other" };
  aborted: {};
}> = defineFailures({
  contended: z.object({ holder: z.object({ pid: z.number() }).exactOptional() }),
  unusable: z.object({ path: z.string(), errno: z.enum(["EACCES", "EROFS", "other"]) }),
  aborted: z.object({}),
});
export type LockFailure = FailureOf<typeof LockFailures>;
```

- The constant is plural, the type singular. A package may declare several sets, one per API family. No package
  redeclares kinds that another package owns, and no `Result` takes an inline `{ kind }` object.
- The annotation names each kind's payload type. It is required: with `isolatedDeclarations`, an exported
  constant needs a written type. It is also checked: `Failures` is invariant in its payload map, so an
  annotation that drifts from the schemas in either direction (a field type, a missing or extra field, a
  missing or extra kind) is a compile error. The annotation a reader sees is the type the schemas produce.
- A kind without payload is written `{}` in the annotation and `z.object({})` in the schemas.

Payload rules:

- A payload is a `z.object`. Optional fields use `.exactOptional()`, to match `exactOptionalPropertyTypes`;
  `.optional()` admits `undefined` and fails the annotation.
- Annotations match the schema output exactly: an array field is `T[]`, not `readonly T[]`.
- A payload may not use the keys `kind`, `message` or `cause`. The call to `defineFailures` fails to compile,
  and at run time it throws an `InvariantError`.
- `make(kind, message, data?, cause?)` always takes the message second; the payload goes third. At run time
  it checks only the call's shape, for callers in plain JavaScript: an undeclared kind, a message that is not
  a string (such as a payload in its place) or data that is not an object throws an `InvariantError`. The
  payload's fields are checked by the compiler only. Data that crosses a boundary is parsed with the set's
  `schema`.
- `cause` is `unknown`. Narrow it before use, for example with `failure.cause instanceof Error`.

Using a set:

```ts
const failure = LockFailures.make("unusable", "lock directory unusable", { path, errno: "EACCES" }, thrown);
LockFailures.make("aborted", "stopped");            // no data for an empty or all-optional payload
return err(failure);                                // Result<Lock, LockFailure>

switch (failure.kind) {
  case "contended": …
  case "unusable": …
  case "aborted": …
  default: return assertNever(failure, "LockFailure");
}

const wire = LockFailures.toWire(failure);          // safe to send or store: no cause
const LockResult = resultSchema(z.object({ token: z.string() }), LockFailures.schema);
```

`toWire` reads each payload field through its declared schema, so a nested key the schema does not declare
(a token inside a hand-made holder) stays in memory with the cause. The wire schema is strict: it rejects a
cause or any other unknown key. A reader on an older release
therefore rejects a failure that carries a payload field added later.

`attempt(fn, toFailure)` turns what `fn` throws into a failure. An `InvariantError` is a bug and is rethrown;
if `toFailure` itself throws, the returned promise rejects.

### Errors and the permitted status unions

Code throws only `InvariantError`, and only for bugs. Everything a caller is expected to handle is a failure
in a `Result`. `isInvariantError` recognises an `InvariantError` from any copy of this package.

One recorded exception: `@keel-kit/contract-kit` throws its own `ContractDefinitionError` for a malformed
contract definition, because it depends on nothing, this package included.

A status-tagged union is used instead of a `Result` only where the status is domain data, not a failure.
There are four:

- event-log's `WriteOutcome`: `landed | duplicate | scope_gone`.
- agent-contract's `Settled`.
- pg-kit's `MigrateResult`.
- approval-gate's `ApplyOutcome`.

### HTTP

`ErrorBody` is the only HTTP error body. `toErrorBody(failure, { requestId })` maps the kind to `error` and keeps
the message. It lifts `retryAfterSeconds` (a finite number, rounded up to whole seconds and never below 0) and `field` (a string)
from the payload when they are present with that type, and takes `requestId` from the options. No other payload
field and never the cause reaches the body. A failure that wants a retry hint carries `retryAfterSeconds`.
The HTTP status for each kind is mapped by the server layer, not here.

## Seams

None: the package is pure. It declares no seam, so it has no `./testing` subpath.

## Testing

- `test/types.test.ts`: type-level checks, verified by the typecheck: `make` takes exactly the kind's
  payload, `FailureOf` narrows in a switch closed by `assertNever`, a drifted annotation and a reserved key
  are compile errors, and `Result` has no default failure type. Each expected error is a `@ts-expect-error`,
  so the typecheck fails if the error disappears.
- `test/result.test.ts`: a cause never appears in `toWire`, schema output or `toErrorBody`; a payload survives
  a round trip through JSON and the schemas; `is`, the reserved-key check and `attempt`.
- `test/wire-compat.test.ts`: every recorded wire file under `test/fixtures/wire/` still parses, and the test
  fails when the folder holds none. `initial.json` is the record taken before the first release; each
  release adds `<version>.json`.
- `test/two-copies.test.ts`: loads the module a second time as a separate copy; `instanceof` fails across the
  copies and `isInvariantError` still works.
- `test/invariant.test.ts`: `./invariant` imports nothing and exports the same error as the root.
- `test/http.test.ts`: what `toErrorBody` lifts and drops, and what `ErrorBody` accepts.

## Lessons

- A failure set exported without an annotation does not compile under `isolatedDeclarations`, and an
  annotation that is not checked drifts from the schemas. An invariant `Failures` makes the one form both
  required and checked.
- zod infers `z.object({})` as `Record<string, never>`; in an intersection with `{ kind }` that makes `kind`
  `never`. `PayloadsOf` maps it to `{}`.
- `.optional()` yields `x?: T | undefined`, which `exactOptionalPropertyTypes` does not accept as `x?: T`. Use
  `.exactOptional()`.
- A strict schema rejects an unknown key; it does not strip it. "No cause on the wire" is a property of
  `toWire` and of the schema's fields, and both are tested.
- `instanceof` fails across two copies of a module. The `InvariantError` mark is a registry symbol
  (`Symbol.for`), so every copy recognises it.
- Retry belongs to the caller: there is no retryable flag, only a kind that carries `retryAfterSeconds`.
- No `map`, `flatMap` or `pipe`: code branches on `ok` and on `kind`.
