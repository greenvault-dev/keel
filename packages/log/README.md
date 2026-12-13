# @keel-kit/log

## Purpose

The one logging seam in keel. Every keel package that logs takes `logger?: Logger` and defaults to
`noopLogger`. `./redact` is the only redaction in keel: other packages call it and define no patterns of their
own. `./json` and `./pino` write the same JSON line per event, with service and commit on every line: `./json`
needs nothing installed, `./pino` needs pino. `./context` keeps request and job context in AsyncLocalStorage.

The root, `@keel-kit/log`, holds the `Logger` type and `noopLogger` only; it builds no logger. To get one:

```ts
import { createJsonLogger } from "@keel-kit/log/json";   // no dependency, node, browser or worker
import { createLogger } from "@keel-kit/log/pino";       // with pino installed
```

## Install

```sh
pnpm add @keel-kit/log
pnpm add pino                        # only for @keel-kit/log/pino
pnpm add -D @keel-kit/contract-kit   # only for the contracts in @keel-kit/log/testing
```

The root, `./redact`, `./json`, `./context` and `./testing/logger` need nothing else: to see the lines of
keel's packages, `createJsonLogger` from `./json` is enough. `pino` and `@keel-kit/contract-kit` are
optional peers: an install never pulls them in, and the entry that imports one fails at load time without it.
Pin exact versions in applications; inside keel, `@keel-kit/log` is a caret peer. Available once keel's
packages are published. Node 22.18 or newer.

| Entry | Platform | Imports |
|---|---|---|
| `@keel-kit/log` | neutral | nothing |
| `@keel-kit/log/redact` | neutral | nothing |
| `@keel-kit/log/json` | neutral | nothing |
| `@keel-kit/log/context` | node | `node:async_hooks` |
| `@keel-kit/log/pino` | node | `pino` (optional peer), `node:async_hooks` |
| `@keel-kit/log/testing` | neutral | `@keel-kit/contract-kit` (optional peer) |
| `@keel-kit/log/testing/logger` | neutral | nothing |

## API

```ts
// @keel-kit/log
const LEVELS = ["debug", "info", "warn", "error"] as const;
type Level = (typeof LEVELS)[number];
type Fields = Record<string, unknown>;
interface Logger {
  debug(event: string, fields?: Fields): void; info(event: string, fields?: Fields): void;
  warn(event: string, fields?: Fields): void;  error(event: string, fields?: Fields): void; // errors under fields.err
  child(fields: Fields): Logger;
}
const noopLogger: Logger;
type RunWithContext = <T>(fields: Fields, fn: () => T) => T;   // implemented by ./context

// @keel-kit/log/redact
const REDACTED = "[redacted]";
const CREDENTIAL_SHAPES: readonly { name: string; pattern: RegExp }[];
interface Redactor { text(s: string): string; value(v: unknown): unknown }
function createRedactor(o?: { exact?: () => readonly string[]; keys?: RegExp }): Redactor;
function isSecretName(name: string): boolean;   // the default rule for secret field names, value() without `keys`
function redactUrl(url: string): string;
function redactHeaders(h: Headers | Record<string, string>): Record<string, string>;
interface SerializedError {
  type: string; message: string; code?: string; stack?: string;
  cause?: SerializedError | "[circular]" | "[depth]";          // the error's cause
  errors?: Array<SerializedError | "[circular]" | "[depth]">;  // an AggregateError's first ten errors
}
function serializeError(err: unknown, r?: Redactor): SerializedError;

// @keel-kit/log/json
interface JsonLoggerOptions { service: string; commit?: string; level?: Level; redact?: Redactor;
  clock?: { now(): number }; destination?: { write(line: string): void };   // default console.log
  context?: () => Readonly<Fields> }                                          // pass logContext
function createJsonLogger(o: JsonLoggerOptions): Logger;

// @keel-kit/log/context
const withLogContext: RunWithContext;
function logContext(): Readonly<Fields>;

// @keel-kit/log/pino
function createLogger(o: { service: string; commit?: string; level?: Level; redact?: Redactor;
  clock?: { now(): number }; destination?: { write(line: string): void } }): Logger;
export { withLogContext, logContext } from "./context";   // the same functions
```

### Logging

An event is a short, stable name such as `"push.sent"`; the details go in fields, never into a formatted
message. An error goes under `err`. A child logger carries its bindings on every line and leaves its parent
unchanged; a call's fields win over the bindings.

```ts
const logger = createLogger({ service: "api", commit: build.commit, redact: createRedactor({ exact: () => loaded.secretValues() }) });
const jobs = logger.child({ component: "jobs" });
jobs.error("job.failed", { jobId, err });
```

A line from `./json` or `./pino`; the two write it byte for byte alike:

```json
{"level":"error","time":"2026-01-01T00:00:00.000Z","service":"api","commit":"abc123","requestId":"r1","component":"jobs","jobId":"j1","err":{"type":"Error","message":"…","stack":"…"},"event":"job.failed"}
```

A failed `fetch` keeps its reason under `err.cause`:

```ts
try {
  await fetch("http://127.0.0.1:59999/");   // nothing listens there
} catch (err) {
  logger.error("upstream.failed", { err });
}
// "err":{"type":"TypeError","message":"fetch failed","stack":"…",
//        "cause":{"type":"Error","message":"connect ECONNREFUSED 127.0.0.1:59999","code":"ECONNREFUSED","stack":"…"}}
```

`time` is the system clock unless `clock` is given. `clock` is structural, `{ now(): number }` in epoch
milliseconds, so a service passes its `Clock` from base without this package importing it. The line keeps its
ISO `time`, in the same place and as a reserved name. A clock that throws, or answers with
anything but a number that makes a date, gives the system time for that line. `memoryLogger` writes no `time`, so it takes no clock.

Lines below `level` (default `"info"`) are dropped; `./json` refuses a level that is not one of the four
with a `RangeError`. The default destination of `./pino` is standard output, that of `./json` is
`console.log`, so it also runs in a browser or a worker. Merge order
on a line: context, then child bindings, then the call's fields, later ones winning. `level`, `time`,
`service`, `commit` and `event` belong to the line: a context field, binding or call field with one of those
names is written as `field.<name>` (`field.level`) and never overrides the line's own. Whatever is thrown
under `err`, an error, a string or a plain object, is written as `serializeError` gives it.

### Without pino

`createJsonLogger` takes the options of `createLogger` and writes the same line through
`destination.write`, with no dependency. It reads context only through its `context` option: on node, pass
`logContext` from `./context`, or lines inside `withLogContext` carry no request or job id.

```ts
import { logContext, withLogContext } from "@keel-kit/log/context";
import { createJsonLogger } from "@keel-kit/log/json";

const logger = createJsonLogger({ service: "worker", level: "debug", context: logContext });
withLogContext({ jobId: "j1" }, () => logger.info("job.started"));
// {"level":"info","time":"…","service":"worker","jobId":"j1","event":"job.started"}
```

### Context

`withLogContext(fields, fn)`, from `./context` or `./pino` (the same function), binds fields to every line logged inside `fn`, sync or async, across awaits.
Nested calls merge, the inner value winning; concurrent runs stay apart. An HTTP guard or a job runner takes it
as `runWithContext` and binds the request or job id once, at the edge. `logContext()` reads the current
fields.

### Redaction

`createRedactor` replaces exact values first, longest first, then the credential shapes. `exact` is read on
every call, so values loaded later are covered; it is normally the environment's secret values.

- `CREDENTIAL_SHAPES`: `bearer`, `jwt`, `github-token`, `github-fine-grained-token`, `npm-token`,
  `slack-token`, `sk-key`, `aws-access-key-id` and `secret-assignment` (`name=value` or `"name": "value"`
  where the name ends in api key, access key, private key, secret key, token, secret or password, in any case
  and camelCase included (`accessToken`, `DB_PASSWORD`), and the value has at least 12 characters; the name
  stays readable). The patterns carry no `g` flag.
- `value(v)` returns a redacted copy: strings and field names through `text`; a field whose name ends in
  the key rule (password, secret, token, api key, access key, private key, secret key, authorization, cookie,
  credentials, or `pass` as its own part of the name: `db_pass`, `dbPass`, not `bypass`) replaced whole when
  its value is a string or an object; errors through `serializeError`; values with `toJSON` (a `Date`, an env
  `Secret`) through their JSON form; a cycle as `"[circular]"`. Numbers and booleans stay, so
  `maxTokens: 4096` survives. `keys` replaces the key rule. It never throws: nesting past 100 levels becomes
  `"[depth]"` and a field whose read throws `"[unreadable]"`.
- `value(v)` also gives every value one form that JSON writes without loss, so the pino adapter and
  `memoryLogger` write the same line:

  | Value | Written as |
  |---|---|
  | bigint | its decimal string: `2n ** 64n` is `"18446744073709551616"` |
  | `NaN`, `Infinity`, `-Infinity` | `"NaN"`, `"Infinity"`, `"-Infinity"` |
  | `-0` | `0` |
  | symbol | its description, `"Symbol(tag)"` |
  | function | `"[function]"` |
  | `undefined` | the field is left out; in an array, `null` |
  | `Headers` | a record as `redactHeaders` gives it, with this Redactor's exact values too |
  | `Map` | a record of its entries, keys as strings, the key rule applied to them |
  | `Set` | an array |
  | `new Number(5)` and other boxed primitives | the primitive, by the rules above |
  | `RegExp` | its source, `"/a+b/g"` |
  | any other object with no own fields (`WeakMap`, a class with only private fields) | its type name, `"[WeakMap]"` |

- `serializeError` redacts type, message, code and stack, then caps message and stack at 2,000 and 8,000
  characters. The error's `cause` and the first ten entries of an `AggregateError`'s `errors` are serialised
  the same way, so `fetch failed` keeps the network error under `err.cause`. The chain stops after five
  causes and 25 nested errors in all; one past that is written as `"[depth]"`, and one that is already being
  written as `"[circular]"`. A cause that is not an error is written like a thrown non-error. A thrown
  non-error object is walked like `value` first, so its secret-named fields go. Redaction always runs before
  truncation. Without a Redactor the credential shapes still apply. It never throws: a property whose read
  throws is left out (the message becomes `"[unreadable]"`).
- `redactUrl` keeps scheme, host and path: userinfo, query and fragment go, and shapes in the path are
  redacted. A URL without an authority (`mailto:`, `data:`) keeps its form. A relative or protocol-relative
  URL is cut at its query and loses any userinfo.
- `redactHeaders` replaces Cookie, Set-Cookie, Authorization, Proxy-Authorization and every name the key rule
  matches (`X-Api-Key`, `X-Auth-Token`); other values go through the shapes. A `Headers` object yields
  lower-case names; a record keeps its names.

The JSON logger, the pino adapter and the fake pass every line through their Redactor; without one they use the shapes only.
A log call never throws: a context field, binding or call field whose read throws is written as
`"[unreadable]"`.

## Seams

- **Logger** is the seam this package owns, implemented by `./json` and `./pino`; `keel.seams` is `["logger"]`. Its contract, `loggerContract` (id
  `logger`), and the wrapper
  `describeLoggerConformance(make, api, o?)` live in `./testing`; `make` returns a `LoggerFactory`, which
  builds a subject (`{ logger, lines() }`) and must use the Redactor it is given.
- `memoryLogger(o?: { redact?: Redactor; context?: () => Readonly<Fields> })` in `./testing/logger` is the
  only Logger fake in keel. It records every level into `lines`, shared with its children, and builds each
  line as the adapter does: reserved names, `err` and redaction alike. Pass `context: logContext` from
  `./context` (no pino needed) to see `withLogContext` fields on its lines; without it a line carries no context.
- Injected into `./json` and `./pino`: the line destination, the clock and the Redactor, with its exact-value
  source; into `./json` also the context source.

```ts
import { vitestApi } from "@keel-kit/contract-kit/vitest";
import { describeLoggerConformance } from "@keel-kit/log/testing";

describeLoggerConformance(() => (o) => {
  const logger = myLogger(o);
  return { logger, lines: () => logger.lines() };
}, vitestApi);
```

## Testing

- `test/logger.contract.test.ts`: `memoryLogger` and the pino adapter pass `loggerContract`: every level
  writes its level and event, fields pass through unchanged, child bindings merge without changing the parent,
  a field or binding with a reserved name never changes the line's own, anything thrown under `err` is written
  as type and message, an error's cause is written under `err.cause` and redacted, values JSON would lose
  (bigint, `NaN`, `undefined`, `Map`, `Set`, `Headers`) are written in the one defined form, and a logger
  built with a Redactor never emits an exact secret, in the event, a binding, a nested field, a field name or
  an error's name, message or code.
- `test/redact.test.ts`: a table per credential shape, ordinary text left alone, exact values literal and
  longest first, redaction before truncation, URL reduction (protocol-relative, opaque and malformed URLs
  included), header names, value walking, secret field names, depth, throwing getters and cycles, the form of
  each value JSON would lose, and error causes: redaction at every level, the five-level limit, cycles and
  aggregate errors.
- `test/json.test.ts`: `createJsonLogger` passes `loggerContract`, writes byte for byte the line of the pino
  adapter (context, bindings, reserved names, bigint, a `Set`, an error with its cause, redaction), shows
  context only through `context`, filters by level, refuses an unknown level, writes to `console.log` by
  default, and `./pino` re-exports the context of `./context`.
- `test/pino.test.ts`: service, commit and level names on the line, each reserved name written once, `time` from
  a given clock and from the system clock without one, the
  level filter, context surviving an await, nested and concurrent contexts, redaction of context fields, and
  `memoryLogger` showing context through `logContext`.

## Lessons

- Redact before truncating: a cut can split a secret into pieces nothing matches.
- Replace exact values longest first, or a shorter value contained in a longer one leaves the rest behind.
- Exact values catch what the process knows; shapes catch what it does not, such as a pasted key. Both run on
  every line, not only on one event stream.
- A regular expression with the `g` flag keeps `lastIndex` between `test` calls; shared patterns carry no
  flag that holds state.
- A name rule like "ends in key" catches `monkey`, and "ends in pass" catches `bypass`; the rules anchor on
  the whole credential word, and a value under 12 characters is not taken for a secret.
- A field that shares a name with the line's own keys must not override them, or an error line can be read
  as debug.
- Startup lines that name where a setting came from are worth keeping, as structured fields rather than
  free text.
