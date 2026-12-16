# Application server kit

This domain provides what a small private web app needs on the server: one Logger seam with keel's only redaction, an environment contract with secret files, request guards, health and shutdown, Web Push, mail, and accounts with one session model, passkeys and device pairing. Each package has a platform-neutral core on `Request` and `Headers`, and thin adapters for Hono, node:http, Node, Postgres and SQLite. Libraries do the protocol and crypto work: @simplewebauthn, web-push, nodemailer, pino, zod 4 and node:crypto. keel writes only small code that is mostly policy. Every credential is a random opaque token stored as its sha256. Expected failures return `Result` from result. Time, randomness and fetch come from base. Every seam ships a contract-kit contract.

## Packages

| package | layer | wave | purpose |
|---|---|---|---|
| log | foundation | 2 | The one Logger seam, `./redact` (the only redaction in keel), `./json` (a JSON-line logger without dependencies), `./context` (request and job context) and a `./pino` adapter. |
| env | core | 3 | An app's environment contract as zod schemas: Secret, RuntimeMode, loading that reports every problem at once (`./node`), SecretManifest and the keel-env bin. |
| http-guard | core | 4 | Request guards on Request and Headers: trusted-proxy client address, rate keys and rate-limit middleware over base's RateLimiter, origin checks, embed policy and ErrorBody mapping, with `./hono` and `./node`. |
| lifecycle | core | 4 | Health and readiness contract, drain and shutdown phases, PeriodicTask over base.every, `./build` BuildInfo, and a `./node` server binding. |
| push | adapter | 4 | The Web Push contract (neutral PushPayload, parseSubscription, presence-report schema), a `./server` sender with VAPID, and a `./durable` queue. |
| auth | adapter | 5 | Accounts and one session model on Request and Headers: argon2id through an injected AuthCrypto with nodeAuthCrypto at `./node`, hashed tokens and capabilities, with `./hono`, `./pg` and `./stores/sqlite` adapters. |
| auth-passkey | adapter | 6 | WebAuthn passkey enrolment and discoverable login on @simplewebauthn, with bounded challenge stores; server binding at `./server`, browser ceremony at `./browser`. |
| auth-pairing | adapter | 8 | Pairs a headless device or CLI with an account by code comparison. Stores only hashed codes and caps attempts; daemon-side hashing at `./device` (node). |
| mail | adapter | 8 | A mail sender port with accepted, failed or uncertain outcomes, over file outbox and SMTP transports. |

Built so far: log, env, http-guard, lifecycle, push, auth, auth-passkey, auth-pairing and mail. None is published yet, and no source project named under Lineage has switched to them.

All packages follow these rules:
- Closed sets are `as const` arrays with derived unions.
- No module-level mutable state.
- `logger?: Logger` everywhere, defaulting to `noopLogger`.
- Nothing outside a `./node` entry or a system implementation reads `process.env`, `Date.now`, `Math.random` or the global `fetch`.
- A safety property is carried by a type that only an arming function can produce.
- Boot fails loudly on misconfiguration and names every problem.
- Brand-free: env prefixes, cookie names, token prefixes, rpName, roles, audiences and copy are passed in by the app.
- Each package declares `keel.layer` and a per-subpath `keel.platforms`.

### log

- **What it is**: The single logging seam in keel. The neutral root defines `Logger`, which every package accepts as `logger?: Logger`. `./redact` is the only place in keel where redaction is defined. drive, agent-claude-wire, browser and this package's pino adapter call it and define no patterns of their own. `./json` and `./pino` write the same JSON line per event, with service and commit on every line: `./json` needs nothing installed, `./pino` needs pino. `./context` keeps request and job context in AsyncLocalStorage.
- **Public surface**:
```ts
// . (neutral)
export const LEVELS = ["debug", "info", "warn", "error"] as const;
export type Level = (typeof LEVELS)[number];
export type Fields = Record<string, unknown>;
export interface Logger {
  debug(event: string, fields?: Fields): void; info(event: string, fields?: Fields): void;
  warn(event: string, fields?: Fields): void;  error(event: string, fields?: Fields): void; // errors under fields.err
  child(fields: Fields): Logger;
}
export const noopLogger: Logger;
/** Binds fields to every line logged inside fn, sync or async. Implemented by ./context (re-exported from ./pino). */
export type RunWithContext = <T>(fields: Fields, fn: () => T) => T;

// ./redact (neutral): the only redaction in keel
export const REDACTED = "[redacted]";
export const CREDENTIAL_SHAPES: readonly { name: string; pattern: RegExp }[]; // Bearer, JWT, gh*_ and fine-grained GitHub tokens, npm and Slack tokens, provider keys, secret-named name=value; no g flag
export interface Redactor { text(s: string): string; value(v: unknown): unknown }
/** Exact values first (longest first), then credential shapes; redaction runs before truncation. */
export function createRedactor(o?: { exact?: () => readonly string[]; keys?: RegExp }): Redactor; // value() redacts field names too and never throws
export function isSecretName(name: string): boolean; // the default rule for secret field names, as value() applies it without `keys`
// value() gives every value a form JSON writes without loss, so the adapter and the fake write the same line: bigint, NaN and infinities as decimal strings, -0 as 0,
// a symbol as its description, a function as "[function]", an undefined field left out (null in an array), Headers as redactHeaders gives it (with the exact values),
// a Map as a record of its entries (keys as strings, key rule applied), a Set as an array, a boxed primitive as its value, a RegExp as its source, any other object without own fields as "[TypeName]"
export function redactUrl(url: string): string;   // scheme, host and path only: no userinfo, query or fragment, also for protocol-relative URLs; mailto:/data: keep their form
export function redactHeaders(h: Headers | Record<string, string>): Record<string, string>; // Cookie, Set-Cookie, Authorization, Proxy-Authorization, token-like
export interface SerializedError { type: string; message: string; code?: string; stack?: string;
  cause?: SerializedError | "[circular]" | "[depth]"; errors?: Array<SerializedError | "[circular]" | "[depth]"> }
export function serializeError(err: unknown, r?: Redactor): SerializedError; // redacts type, message, code and stack (a thrown object by field name too), then caps message 2,000 and stack 8,000 chars
// cause and an AggregateError's first ten errors are serialised the same way, each level redacted and capped; five causes deep and 25 nested errors in all, then "[depth]";
// an error already being written is "[circular]"; a non-error cause is written like a thrown non-error

// ./json (neutral): createJsonLogger(o: JsonLoggerOptions): Logger — the options of ./pino's createLogger plus context?: () => Readonly<Fields>;
//   writes the same JSON line as ./pino with no dependency; default destination console.log; an unknown level throws RangeError
// ./context (node): withLogContext: RunWithContext; logContext(): Readonly<Fields> — AsyncLocalStorage, no pino

// ./pino (node)
export function createLogger(o: { service: string; commit?: string; level?: Level; redact?: Redactor;
  clock?: { now(): number }; destination?: { write(line: string): void } }): Logger;   // without redact, the credential shapes still apply; without clock, time is the system clock
// level, time, service, commit and event are the line's own: a field with one of those names is written as field.<name>; anything thrown under err is serialised
// time is the ISO form of clock.now() (epoch milliseconds, which base's Clock satisfies without an import); a clock that throws or answers with anything but a number that makes a date falls back to the system clock for that line
export { withLogContext, logContext } from "./context";   // re-exported, the same functions

// ./testing/logger: the only Logger fake in keel
export type LogLine = { level: Level; event: string } & Fields;
export function memoryLogger(o?: { redact?: Redactor; context?: () => Readonly<Fields> }): Logger & { lines: ReadonlyArray<LogLine> }; // builds lines like ./pino, without time; pass logContext to see withLogContext fields
// ./testing: loggerContract: Contract<LoggerFactory>, describeLoggerConformance(make, api, o?)
//   LoggerFactory = (o: { redact?: Redactor }) => { logger: Logger; lines(): ReadonlyArray<LogLine> }
```
- **Depends on**: pino (optional peer, `./pino` only; `./json` and `./context` need nothing); contract-kit (`./testing` only, an optional peer).
- **Injected seams**: the line destination; the time source (`clock`, structurally `{ now(): number }`, so a service passes its base `Clock`); the exact-value source (normally env's `Loaded.secretValues`). `keel.seams` is `["logger"]`.
- **Conformance kit**: `loggerContract` (contract id `logger`) checks that each level writes its level and event, that child bindings merge without mutating the parent, that fields pass through unchanged, that a field or binding with a reserved name never changes the line's own level, event, time, service or commit, that anything thrown under `err` (an error or a plain value) is written as type and message, that an error's cause is written under `err.cause` and redacted, that values JSON would lose (bigint, `NaN`, `undefined`, `Map`, `Set`, `Headers`) are written in the one defined form, and that a logger built with a Redactor never emits an exact secret, not even as a field name or an error's name or code. The subject is a factory that takes the Redactor, so the fake and the pino adapter run the same cases. `./redact` has table tests for each shape, longest-first replacement, redaction before truncation, URL reduction, header names, the form of each value JSON would lose, and the cause chain's depth limit and cycles. A context test checks that fields survive an await.
- **Lineage**:
  - nestfinder `packages/sdk/src/redact.ts`: keeps exact-value plus shape redaction, longest first, before truncation, and its `sk-` shape matching a key glued on after `_`. It was used only for the agent event log; now it covers every line and every package.
  - mobile-code (`console.warn('[server] ...')` in `server/src`): keeps startup lines that name where a setting came from. The logs were unstructured.
- **Not included**: a `fatal` level (`error` plus a process exit is the caller's choice); OpenTelemetry (no repository runs it; add it with `--import` when needed); log shipping (the cluster collects stdout).

### env

- **What it is**: An app declares its environment once, as zod schemas plus metadata. It loads that declaration from env vars and secret files, and gets every problem reported at once. The same declaration generates `.env.example` and a neutral `SecretManifest`. Any secret variable also accepts `NAME_FILE`, and setting both `NAME` and `NAME_FILE` is an error. Packages that read env (mail, push, auth) export prefix-taking fragments that the app merges into its own contract.
- **Public surface**:
```ts
// . (neutral)
export const RUNTIME_MODES = ["development", "test", "production"] as const;
export type RuntimeMode = (typeof RUNTIME_MODES)[number];
export class Secret<T = string> { constructor(v: T); reveal(): T; toString(): "[secret]"; toJSON(): "[secret]" } // util.inspect gives "[secret]" too
export interface VarMeta<T> { description: string; example?: string; default?: T; secret?: boolean; requiredIn?: readonly RuntimeMode[] }
/** S: a secret. O: the loaded value may be undefined. requiredIn is resolved from the meta by envVar. */
export interface VarSpec<T = unknown, S extends boolean = boolean, O extends boolean = boolean> { readonly kind: "var";
  readonly schema: z.ZodType<T>; readonly meta: VarMeta<T>; readonly secret: S; readonly optional: O; readonly requiredIn: readonly RuntimeMode[] }
export type VarRecord = { readonly [key: string]: VarSpec };
export interface VarGroup<S extends VarRecord = VarRecord> { readonly kind: "group"; readonly group: string; readonly switch?: string; readonly vars: S }
export type GroupRecord = { readonly [key: string]: VarGroup };
export interface OneOf<G extends GroupRecord = GroupRecord, R extends boolean = boolean> { readonly kind: "oneOf";
  readonly name: string; readonly groups: G; readonly required: R }
export type EnvEntry = VarSpec | VarGroup | OneOf;
export type EnvShape = { readonly [key: string]: EnvEntry };
/** Secret and optionality are inferred from the meta by internal SecretOf and OptionalOf; a meta typed only as VarMeta<T> leaves both boolean.
 *  M is not inferred as const, so a default written as an array or object literal types as T, not as a readonly tuple T refuses. */
export function envVar<T, M extends VarMeta<T> = VarMeta<T>>(schema: z.ZodType<T>, meta: M): VarSpec<T, SecretOf<M>, OptionalOf<M>>;
/** All-or-none group, optionally behind a switch var; a stray member while off is a problem. */
export function envGroup<const S extends VarRecord>(g: { group: string; switch?: string; vars: S }): VarGroup<S>;
/** Exactly one (at most one when required is false) of several groups. */
export function envOneOf<const G extends GroupRecord, const R extends boolean>(o: { name: string; groups: G; required: R }): OneOf<G, R>;
/** True when the first step on the input declares the unset case (.optional(), .nullish(), .default(), .prefault(), .catch()
 *  or z.undefined(), looked for through pipes, nullable, readonly, lazy and union options) and the whole schema then succeeds
 *  on undefined; it runs the schema on undefined only in that case. A transform, and so a preprocess, declares nothing. */
export function schemaCoversUnset(schema: z.core.$ZodType): boolean;
export type InferEnv<S extends EnvShape> = { readonly [K in keyof S]: /* per entry: */ };
//   never promises more than a load delivers: wherever a load gives undefined, the type holds it
//   var: T, or Secret<Exclude<T, undefined>> for a secret (| undefined when its schema is optional);
//        | undefined when it has no default and some mode is outside its requiredIn
//   group: { readonly [member]: var value } | undefined
//   oneOf: the union over its keys K of { readonly which: K; readonly values: members of G[K] }; | undefined unless required

export const EnvProblems: Failures<{ missing: { name: string }; invalid: { name: string }; value_and_file: { name: string };
  file_unreadable: { name: string }; file_empty: { name: string }; partial_group: { name: string };
  stray_while_off: { name: string }; conflicting_groups: { name: string }; none_of_required: { name: string };
  unknown_prefixed: { name: string } }> =
  defineFailures({ missing: z.object({ name: z.string() }), invalid: z.object({ name: z.string() }),
    value_and_file: z.object({ name: z.string() }), file_unreadable: z.object({ name: z.string() }),
    file_empty: z.object({ name: z.string() }), partial_group: z.object({ name: z.string() }),
    stray_while_off: z.object({ name: z.string() }), conflicting_groups: z.object({ name: z.string() }),
    none_of_required: z.object({ name: z.string() }), unknown_prefixed: z.object({ name: z.string() }) });
export type EnvProblem = FailureOf<typeof EnvProblems>;
export const EnvFailures: Failures<{ env_invalid: { problems: EnvProblem[] } }> =
  defineFailures({ env_invalid: z.object({ problems: z.array(z.custom<EnvProblem>()) }) });   // every problem, in declaration order
export type EnvFailure = FailureOf<typeof EnvFailures>;
export const ReadFailures: Failures<{ not_found: {}; is_directory: {}; not_a_file: {}; permission_denied: {}; unreadable: {} }> =
  defineFailures({ not_found: z.object({}), is_directory: z.object({}), not_a_file: z.object({}), permission_denied: z.object({}),
    unreadable: z.object({}) });
export type ReadFailure = FailureOf<typeof ReadFailures>;   // a load keeps only the kind; the source's message and cause are dropped
export interface EnvSource { env: Readonly<Record<string, string | undefined>>; readFile(path: string): Result<string, ReadFailure> }
  // never throws; a load takes a throw, a non-string text or an unknown failure kind as unreadable and keeps nothing of it
export interface Loaded<S extends EnvShape> { values: InferEnv<S>; mode: RuntimeMode; secretValues(): readonly string[] }
export const VAR_ROLES = ["value", "switch", "mode"] as const;
export type VarRole = (typeof VAR_ROLES)[number];
/** One variable a contract reads, as example(), manifest() and the conformance kit see it. */
export interface EnvVarInfo { readonly name: string; readonly role: VarRole; readonly description: string; readonly secret: boolean;
  readonly fileVar?: string; readonly requiredIn: readonly RuntimeMode[];   // for a group member: while its group is on
  readonly group?: string; readonly oneOf?: string; readonly oneOfRequired?: boolean }   // oneOfRequired is set with oneOf
export interface EnvContract<S extends EnvShape> {
  readonly prefix: string;
  load(source: EnvSource): Result<Loaded<S>, EnvFailure>;   // a source without env and readFile throws InvariantError naming what it lacks
  example(): string;                 // .env.example text, never a real-looking secret
  manifest(): SecretManifest;
  merge<T extends EnvShape>(other: EnvContract<T>): EnvContract<S & T>;
  vars(): readonly EnvVarInfo[];     // declaration order, the mode variable first
}
export function defineEnv<const S extends EnvShape>(o: { prefix: string; vars: S; modeVar?: string }): EnvContract<S>;
export interface SecretManifestEntry { name: string; fileVar: string; description: string; requiredIn: RuntimeMode[] }
export interface SecretManifest { version: 1; entries: SecretManifestEntry[] }
export const secretManifestSchema: z.ZodType<SecretManifest>;   // strict objects
export function formatProblems(problems: readonly EnvProblem[]): string;   // a heading, then one "kind: message" line per problem

// ./node
export function processEnvSource(): EnvSource;
  // a copy of process.env taken when called; only a regular file of at most 1 MiB is read, as UTF-8: a directory is is_directory,
  // any other non-regular file (/dev/null, devices, a FIFO, a socket) not_a_file, a larger file unreadable;
  // opened non-blocking and checked on the open file
export function loadOrExit<S extends EnvShape>(c: EnvContract<S>, o?: { source?: EnvSource; logger?: Logger }): Loaded<S>; // all problems, exit 1
export function exitWithProblems(problems: readonly EnvProblem[], o?: { logger?: Logger }): never; // loadOrExit's failure path, for problems a later check finds
// bin keel-env example|manifest|check <module> [--export <name>]   (manifest prints SecretManifest JSON)
//   exit 0 done, 1 the environment is invalid (check), 2 usage, a module that fails to load or throws, or no single contract
// ./testing/env-source  fakeEnvSource(env, files?)   (any path not in files is not_found)
// ./testing  envContractContract: Contract<EnvContractSubject>, describeEnvContractConformance(make, api, o?: EnvContractConformanceOptions)
//   EnvContractSubject = { contract: EnvContract<EnvShape>; validEnv?: Readonly<Record<string, string>> }
//   EnvContractConformanceOptions = RunOptions & { validEnv?: Readonly<Record<string, string>> }   (make returns the contract)
//   envSourceContract: Contract<EnvSourceFactory>, describeEnvSourceConformance(make, api, o?)
//   EnvSourceFactory = (f: { env; files }) => { source: EnvSource; path(name: string): string; close?(): void | Promise<void> }
```
- **Rules**:
  - A variable's env name is the contract prefix plus its key, and its value is keyed by that key. Group and envOneOf keys only structure the values; a group's switch and members are flat env names under the same prefix. `modeVar` is a full name. Prefixes and names hold only letters, digits and `_`.
  - An empty variable counts as unset, for values, secret files, switches and the mode alike. An unset variable is `missing` in the modes of its `requiredIn`. Elsewhere it takes its default, else what a schema that takes the unset case makes of `undefined`, else `undefined`.
  - `schemaCoversUnset` alone decides whether a schema takes the unset case, and that one decision drives envVar's `requiredIn`, `load()`, `manifest()` and `example()`. A coercing parse of `undefined` never supplies a value: `z.coerce.string()`, `z.coerce.boolean()` and `z.any()` declare nothing and are never run on it, so the variable stays required until `.optional()` is added. `z.preprocess(fn, z.string())` stays required; `.optional()` outside it takes the unset case and fn never sees it. A schema that lets `undefined` in and then refuses it (`z.string().optional().pipe(z.string().min(8))`), or throws on it, is required. A schema that took the unset case when declared and refuses it at a load is reported `missing`, never loaded as `undefined`; one that throws or returns a promise there is `invalid`.
  - Without `requiredIn`, a variable is required in every mode, unless a default or such a schema covers the unset case; then it is required in none.
  - The mode is production when `modeVar` is unset or not declared, so a forgotten setting gets the strictest checks. Any other value is `invalid`, and the load continues as production.
  - `NAME_FILE` is accepted for secrets only. The file is read through `EnvSource.readFile`. A leading byte order mark and the final line breaks (`\n`, `\r\n` or a lone `\r`, any number of them) are dropped; spaces and everything else are kept. A file of only whitespace or NUL bytes is `file_empty`. Both file problems name the `_FILE` variable and never repeat the path it holds, which may be the secret itself. `file_unreadable` gives the reason (not found, not a file for a directory or any other non-regular file, no permission, unreadable) and carries a fresh ReadFailure of that kind only as its cause; a failure the source returns that is not a ReadFailure counts as unreadable, and so does a source that throws, or returns a text that is not a string.
  - A secret takes no default, neither in its meta nor from its schema (`.default()`, `.prefault()`, `.catch()`); either throws `InvariantError`. A secret whose schema is `.optional()` loads as `undefined` while unset, never as a Secret that holds `undefined`.
  - envVar runs the schema on a `default` and throws `InvariantError` when the schema refuses it (`z.coerce.number().min(1)` with `default: 0`), unless the refusal is a root `invalid_type`: the schema then takes another kind of input than the default (a transform from text, `z.stringbool()` given a boolean), cannot judge it, and the default is taken as written.
  - `secretValues()` holds each loaded secret's text as read and, when it differs, its parsed string form, so a Redactor covers both. Values the schema derives (a field of a JSON secret) are not listed; the app adds them to its redactor.
  - A group without a switch is on when any member is set, directly or through `_FILE`; each member still unset and required in the mode is `partial_group`.
  - A group's switch accepts `on`, `true`, `1` and `off`, `false`, `0`, in any case; unset means off. Each member set while off is `stray_while_off`, a required member missing while on is `partial_group`, and any other switch value is `invalid`. A group with a problem has the value `undefined`.
  - In an envOneOf, two groups on is `conflicting_groups`, and none on in a required one is `none_of_required`. Both carry the envOneOf's name in `name`. The message lists the groups and their member env names: what is set for a conflict, everything to choose from for none. `which` is the group's key.
  - A non-empty variable that starts with a non-empty prefix of any merged contract and is not declared is `unknown_prefixed`. The declared names include the `_FILE` names of secrets, the switches and the mode variable. A contract with an empty prefix adds no such check. When the name is the `_FILE` twin of a declared non-secret, the message adds that only secrets accept `_FILE`.
  - A message never carries a secret's value, and no cause carries a secret or a `_FILE` value. An invalid secret's message gives only its issue codes, from zod's closed set (any other code reads as `custom`), and its error functions never run to make a message; they run only where zod runs them while parsing, inside `.catch()`. A throwing or promise-returning schema gets a fixed text. An invalid non-secret gives zod's issue messages as written, which a custom message may make quote the value; every other message names variables and fixed reasons only.
  - A schema whose transform, refinement, preprocess or error function throws makes its variable `invalid`. Error functions (the check's, the schema's and the global ones) run inside the same guard as the parse; load() catches the throw, drops the thrown error (its message may quote the value) and goes on, so every other problem is still reported.
  - The parse runs zod's async mode through its internal run entry, so a promise a step returns is handed back rather than dropped. A thenable from any realm, whether returned, returned by an error function or found in the parsed value where it is looked for, is observed and makes the variable invalid with its own message, so none rejects unhandled. In the parsed value, a thenable is looked for in the value itself and, down to 8 levels (`THENABLE_SEARCH_DEPTH`, internal), the entries of arrays, plain objects and Errors (string and symbol keys, enumerable or not, data properties only) and the keys and values of Maps and members of Sets, read through the built-in methods. Nothing else is looked into: a value a schema builds (a class instance, a closure, a proxy) and any promise the app starts inside it are the app's; a secret's schema should return data, not live objects. While the parse runs, a watch on `instanceof Promise` collects every promise zod tests, as a second net. It is off where the runtime freezes its intrinsics, and there a promise zod itself drops cannot be observed; none is known with the pinned zod. An error function on a definition the app has frozen cannot be watched. envVar throws `InvariantError` for a schema holding a function declared async, error functions included, and for one that returns a promise on `undefined`.
  - This guard depends on zod internals, not its public API: the run entry, how an issue becomes a message, and where definitions hold their error functions. The package's tests pin that behaviour on the zod version the workspace catalog pins.
  - `merge` keeps each contract's prefix and shape, and the merged contract's prefix is the receiver's. defineEnv and merge throw `InvariantError` on a key, env name, group label or envOneOf name declared twice, on two different mode variables, and on a contract not made by `defineEnv` in the same copy of the package. envVar throws on a schema with an async function. envVar, envGroup and envOneOf throw on an empty description, label or name, an empty group or envOneOf, and a switch that is also a member.
  - `example()` writes a header line, the mode variable with an empty value, then one block per variable: its description, a facts line (secret with the `_FILE` hint; required, required in some modes or optional; the default) and `NAME=value` with the example, else the default. A secret's value is always empty, even when the meta gives an example. Group switches and members are commented out under a group header, so copying the file turns no group on, and an envOneOf gets an "exactly one of" or "at most one of" header. A value that an env file would split is JSON-quoted.
  - `manifest()` lists secrets in declaration order. A top-level secret's `requiredIn` is its resolved modes; a member of a group or envOneOf has none, because it is needed only while its group is on.
  - `loadOrExit` writes `formatProblems` to standard error synchronously before it exits 1, so no problem is lost to a pipe on exit. It logs `env.invalid` with each problem's kind and name, and `env.loaded` with the mode and prefix.
  - The keel-env bin takes the export named by `--export` when given, else the default export, else the module's only export that has the EnvContract shape. The shape check works across copies of the package. `check` loads through `processEnvSource` and prints `formatProblems` to standard error. An error the app's code throws, as the module loads or from the contract's methods, is printed as its name and Node error code only, each only when it has the standard shape, plus a line saying the message is withheld and to run the module with node directly; the bin exits 2.
- **Depends on**: base (`errorCode`, in `./node`), result, log, contract-kit (`./testing` only); zod (peer).
- **Injected seams**: `EnvSource`; `keel.seams` is `["env-source"]`. `processEnvSource` and `fakeEnvSource` both pass its contract. The app supplies the prefix and every variable name.
- **Conformance kit**: `envContractContract` (contract id `env-contract`) runs against any app's contract and sees it only through `vars()`, `manifest()`, `example()` and `load()`. It checks:
  - that every secret is in the manifest with its file variable, nothing else is, and the manifest parses;
  - that `example()` names every variable and gives no secret a value;
  - `value_and_file`, `file_unreadable` and `file_empty` for every secret;
  - that no problem message or loaded value contains a secret, read directly or from a file;
  - that a loaded contract wraps every secret in a Secret, keeps it out of the serialised values and lists it in `secretValues()`;
  - that a Secret never survives `JSON.stringify`, `util.inspect` or a template string;
  - that an envOneOf reports `conflicting_groups` naming the members, a required one `none_of_required` naming them, and an optional one no `none_of_required`;
  - that undeclared prefixed names are each `unknown_prefixed`.

  The loading case runs once per group of the widest envOneOf. Each run turns on one group of every envOneOf and every switch, and sets every secret to a canary, or to its value from `validEnv` when given; `validEnv` supplies the non-secret values. Across the runs every secret is loaded at least once, directly and as a file. A contract the kit cannot load fails the case rather than skipping it; its hint says whether a secret's schema rejected the kit's own value or the value validEnv gave. A schema that returned a promise fails the loading case with a hint naming it as the cause. Cases that do not apply, such as the envOneOf cases for a contract without one or the unknown-name case for an empty prefix, pass vacuously. `envSourceContract` (contract id `env-source`) checks that `env` holds the given variables, that `readFile` returns a file unchanged with its line breaks, and that a missing file is `not_found`, returned rather than thrown. Golden tests cover `example()` and `manifest()`.
- **Lineage**:
  - nestfinder `apps/api/src/config.ts:81-89` readSecretsKey and `mail/delivery-config.ts`: keeps secrets from mounted files and the error when a setting is present while its switch is off. The secret-file rule was hand-coded once per secret; now every secret var has it.
  - Designed new: all-or-none groups name their missing members and conflicts are detected. A feature must not disable itself silently; envGroup and envOneOf declare them, and boot fails.
  - Designed new: a first step that lets `undefined` in says nothing about the whole schema, so whether a variable may stay unset is decided in one place, from the declaration and a run on `undefined`, and the loader, manifest and example ask that place.
  - Designed new: zod runs error functions when it makes an issue's message, after a plain parse returns and inside `.catch()`, so they are guarded like the parse, and a secret's messages are never made.
  - Designed new: a `_FILE` variable is where an operator pastes the secret by mistake, so its value is never echoed.
  - Designed new: an error from the app's module may quote the environment, so the bin prints its name, not its message.
  - mobile-code `server/src/config.ts` ConfigSchema: keeps per-variable docs and cross-field refusals. Descriptions lived only in comments, and no example file or secret list existed.
- **Not included**: ExternalSecret YAML (k3s-publish renders it from `keel-env manifest` JSON); hot reload (config is derived once at boot); reading a secret store directly (the cluster syncs secrets into mounted files); dotenv (Node's `--env-file` covers local dev).

### http-guard

- **What it is**: Pure request guards on `Request` and `Headers`. It provides:
  - the client address behind trusted proxies, given as a CIDR list only;
  - rate keys with IPv6 widened to /64, and the Hono `rateLimit` middleware over base's RateLimiter, which maps `rate_limited` to 429 with Retry-After;
  - origin checks against the request host or a host list, with same-site requests refused;
  - a host pin, a JSON content type check, a byte cap on request bodies and an embed-origin allowlist;
  - request ids;
  - the loopback and IP-literal checks that push, log-stream, pg-test and cli-pin share.

  It also owns the HTTP failure kinds and the catalog that maps any failure to a status and a result/http `ErrorBody`. It never parses cookies: auth answers whether an ambient credential is present.
- **Public surface**:
```ts
// . (neutral)
export interface TrustedProxies { has(address: string): boolean }
export const TrustedProxyFailures: Failures<{ bad_cidr: { entry: string } }> =
  defineFailures({ bad_cidr: z.object({ entry: z.string() }) });
export type TrustedProxyFailure = FailureOf<typeof TrustedProxyFailures>;  export type BadCidr = TrustedProxyFailure;
/** Addresses and CIDR prefixes, IPv4 and IPv6; an empty list trusts nothing. entry is the first bad entry, the message names every one. */
export function parseTrustedProxies(cidrs: readonly string[]): Result<TrustedProxies, TrustedProxyFailure>;
export function clientAddress(headers: Headers, peer: string, trusted: TrustedProxies): string; // right-to-left walk, normal form
export function rateKey(address: string): string;   // IPv4 as is; other IPv6 (incl. embedded v4 tail) as "prefix::/64"; other text trimmed
export interface LoopbackOptions { subdomains?: boolean }   // default true; false: the bare name localhost only (no subdomain, no trailing dot), for callers that connect by name
/** localhost, *.localhost (one trailing dot allowed), 127.0.0.0/8, ::1 and ::ffff:127.0.0.0/104; IPv6 bare or bracketed; no port. */
export function isLoopbackHost(host: string, o?: LoopbackOptions): boolean;
export function isIpLiteral(host: string): boolean;   // strict dotted IPv4, or IPv6 bare or bracketed (zone id allowed); no port
// LimitRule, RateLimiter, LimitTicket, RateLimiterFailures (rate_limited { rule, retryAfterMs }) and memoryRateLimiter are base's.
export declare class LoopbackOriginAllowance { private constructor() }   // branded: checkOrigin ignores a forged object
export const NOT_ARMED_REASONS = ["production", "non_loopback_bind"] as const;   // NotArmedReason
export const LoopbackFailures: Failures<{ not_armed: { reason: NotArmedReason } }> =
  defineFailures({ not_armed: z.object({ reason: z.enum(NOT_ARMED_REASONS) }) });
export type LoopbackFailure = FailureOf<typeof LoopbackFailures>;  export type NotArmed = LoopbackFailure;
export function allowLoopbackOrigins(o: { mode: RuntimeMode; bindHost: string }): Result<LoopbackOriginAllowance, LoopbackFailure>;
export type OriginExpectation = { kind: "request-host" } | { kind: "hosts"; hosts: readonly string[] };
export const SAFE_METHODS = ["GET", "HEAD", "OPTIONS"] as const;  export function isSafeMethod(method: string): boolean;
export const ORIGIN_PASSES = ["safe_method", "same_origin", "no_ambient_credential"] as const;   // OriginPass
export const OriginFailures: Failures<{ same_site: {}; cross_site: {} }> =
  defineFailures({ same_site: z.object({}), cross_site: z.object({}) });
export type OriginFailure = FailureOf<typeof OriginFailures>;
export interface CheckOriginOptions { expect: OriginExpectation; ambientCredential: boolean; loopback?: LoopbackOriginAllowance }
export function checkOrigin(req: Request, o: CheckOriginOptions): Result<OriginPass, OriginFailure>;
export interface EmbedPolicy { allowedOrigins: readonly string[]; allowNoOrigin: boolean; allowSameOrigin: boolean }
export const EmbedFailures: Failures<{ origin_not_allowed: {} }> = defineFailures({ origin_not_allowed: z.object({}) });
export type EmbedFailure = FailureOf<typeof EmbedFailures>;  export type OriginNotAllowed = EmbedFailure;
export function checkEmbed(req: Request, o: EmbedPolicy): Result<Headers, EmbedFailure>;  // Vary: Origin always, ACAO for a listed origin
export function varyOrigin(headers: Headers): void;   // adds Origin to Vary once; for refusals, which return no headers
export function checkHost(req: Request, allowedHosts: readonly string[]): boolean;
export function isJsonContentType(h: Headers): boolean;   // application/json and application/*+json, parameters allowed

export const HttpFailures: Failures<{ unauthorized: {}; forbidden: {}; cross_origin_forbidden: {}; origin_not_allowed: {};
  host_forbidden: {}; unsupported_content_type: {}; body_too_large: {}; bad_request: {}; malformed_json: {}; invalid_body: { field?: string };
  rate_limited: { retryAfterSeconds: number }; not_found: {}; conflict: {}; unavailable: {}; internal: {} }> =
  defineFailures({ unauthorized: z.object({}), forbidden: z.object({}), cross_origin_forbidden: z.object({}),
    origin_not_allowed: z.object({}), host_forbidden: z.object({}), unsupported_content_type: z.object({}),
    body_too_large: z.object({}), bad_request: z.object({}), malformed_json: z.object({}),
    invalid_body: z.object({ field: z.string().exactOptional() }), rate_limited: z.object({ retryAfterSeconds: z.number() }),
    not_found: z.object({}), conflict: z.object({}), unavailable: z.object({}), internal: z.object({}) });
export type HttpFailure = FailureOf<typeof HttpFailures>;  export type HttpFailureKind = HttpFailure["kind"];
export const HTTP_STATUS: { readonly [K in HttpFailureKind]: number };   // 401; 403 x4; 415; 413; 400 x3; 429; 404; 409; 503; 500
export const HTTP_MESSAGES: { readonly [K in HttpFailureKind]: string }; // the fixed message of each kind
export function httpFailure(kind: Exclude<HttpFailureKind, "rate_limited" | "invalid_body">): HttpFailure;   // with its fixed message
export interface ErrorCatalog<F extends FailureBase> {
  status(f: F): number;
  response(f: F, o?: { requestId?: string }): Response; // JSON toErrorBody, Cache-Control: no-store, Retry-After, X-Request-Id
  handles(value: unknown): value is F;                  // a failure set's shape check passes and the kind has a status
}
export interface FailureSet<F extends FailureBase> { is(value: unknown): value is F }   // result's Failures fits
/** A status outside 100 to 599 throws. An app's catalog lists HttpFailures beside its own set and spreads HTTP_STATUS. */
export function defineErrorCatalog<F extends FailureBase>(
  failures: FailureSet<F> | readonly FailureSet<F>[], status: { [K in F["kind"]]: number }): ErrorCatalog<F>;
export const httpErrorCatalog: ErrorCatalog<HttpFailure>;   // defineErrorCatalog(HttpFailures, HTTP_STATUS)
export const REQUEST_ID_HEADER = "x-request-id";  export const REQUEST_ID_BYTES = 16;
export function requestIdFor(headers: Headers, peerTrusted: boolean, random: Random): string; // incoming only from a trusted peer and only [A-Za-z0-9._:-]{1,128}
export const DEFAULT_BODY_LIMIT_BYTES = 1_048_576;   // an estimate for JSON APIs
export type BodyTooLarge = Extract<HttpFailure, { kind: "body_too_large" }>;
/** UTF-8 text; a Content-Length over the cap is refused before reading, a stream is cut off once past it; no body reads as "". */
export function readCappedText(request: Request, limit: number): Promise<Result<string, BodyTooLarge>>;
export type MalformedJson = Extract<HttpFailure, { kind: "malformed_json" }>;  export type InvalidBody = Extract<HttpFailure, { kind: "invalid_body" }>;
/** readCappedText, then JSON.parse (malformed_json, an empty body included), then the optional zod schema (invalid_body, field the dotted path of the first issue). */
export function readJson(request: Request, limit: number): Promise<Result<unknown, BodyTooLarge | MalformedJson>>;
export function readJson<T>(request: Request, limit: number, schema: z.ZodType<T>): Promise<Result<T, BodyTooLarge | MalformedJson | InvalidBody>>;

// ./hono (neutral)
//   guard({ trusted, origin, peer(c), random, ambientCredential(req): boolean | Promise<boolean>, pinHosts?, loopback?,
//           bodyLimitBytes?, requireJson?, runWithContext?, catalog?, logger? })
//     sets c.var requestId, clientAddress and rateKey (HttpGuardEnv, HttpGuardVariables); order: ids, runWithContext, host pin,
//     origin, JSON on unsafe bodies (a body: Content-Length > 0, else Transfer-Encoding, else a body under a Content-Type), body cap
//   embed(resolve: EmbedResolver, o?: { catalog? })   EmbedResolver = (c) => EmbedPolicy | undefined | Promise<…>
//     404 for undefined, 403 refusals, 204 preflights (EMBED_PREFLIGHT: GET, POST, OPTIONS; content-type; max-age 600), all with Vary: Origin
//   rateLimit(limiter: RateLimiter, rules: readonly RateRule[] | RateRules, o?: { catalog?, logger? })
//     RateRule = Omit<LimitRule, "key"> (keyed on the client's rate key); RateRules = (c, client: { address, rateKey }) => readonly LimitRule[]
//     answers base's rate_limited as HttpFailures rate_limited { retryAfterSeconds } (429, Retry-After rounded up, at least 1)
//   errorHandler(catalog, { logger? }): a thrown failure the catalog handles as is; a thrown Error only through its cause
//     (guard wraps non-Error throws, so this holds on hono 4 and 5); an HTTPException keeps its status and the headers in
//     HTTP_EXCEPTION_HEADERS (www-authenticate, proxy-authenticate, allow, retry-after), named by HTTP_EXCEPTION_KINDS
//     (400 bad_request ... 422 invalid_body, 429 rate_limited; another 4xx bad_request, another 5xx internal);
//     anything else internal (500) with a fixed message, logged
// ./node (node)
//   peerOf(req): string   ("" once node has detached the socket, as after the body cap destroyed the request)
//   UNUSABLE_HOST = "unusable-host.invalid"
//   toRequest(req: IncomingMessage, o?: { bodyLimitBytes?, fallbackHost?, response? }): Request
//     never throws on client input: an absolute-form target gives its own host and path and the Host header is ignored
//     (RFC 9112 3.2.2; the scheme stays the socket's); a request naming no host is built on fallbackHost (default "localhost");
//     a named host the URL parser refuses is built on UNUSABLE_HOST, which no pin lists; CONNECT/TRACE/TRACK become a bodiless
//     Request reporting the method; past the cap the body errors with body_too_large as its cause; the signal aborts when the
//     client leaves before the request completed, and with `response` also before the answer finished
//   writeResponse(res, response, o?: { logger? }): Promise<void>   (node's standard reason phrase when statusText is empty, each Set-Cookie kept, backpressure honoured, body cancelled when the client leaves)
// ./testing (neutral): clientAddressTable, originMatrix and originRequest (data); clientAddressContract, describeClientAddressConformance,
//   originContract, describeOriginConformance over them   (rateLimiterContract is base/testing's)
```
- **Rules**:
  - Addresses are held in one 16-byte form, IPv4 as v4-mapped, so an IPv4 prefix matches a mapped peer and never the IPv6 address with the same bits. Octets are strict decimal (no leading zero, no short forms such as `127.1`), host bits below a prefix are ignored, and an X-Forwarded-For hop may carry a port (`v4:port`, `[v6]:port`).
  - An untrusted peer is the client and its X-Forwarded-For is never read. Behind a trusted peer the hops are walked right to left past trusted ones, and the first untrusted hop is the client. Hops left of it are never read; a hop that is not an address ends the walk at the trusted hop to its right.
  - checkOrigin: a safe method passes, and so does a request without an ambient credential. With an armed allowance a loopback Origin on any port passes as `same_origin`. Then Sec-Fetch-Site decides (`same-site` is `same_site`, `cross-site` is `cross_site`); without it the Origin, else the Referer, must name the request's own host. `Origin: null` or an unparseable Origin never falls back to the Referer. Under `hosts`, the request's own host must also be listed.
  - checkHost compares case-insensitively with :80 and :443 ignored; a trailing dot is a different host.
  - checkEmbed refuses an unlisted origin, `Origin: null`, a request without an Origin unless `allowNoOrigin`, and the request's own origin unless `allowSameOrigin`. Same-origin is decided by host.
  - guard asks `ambientCredential` only for unsafe methods. `requireJson` defaults to true and `bodyLimitBytes` to `DEFAULT_BODY_LIMIT_BYTES`; `Infinity` turns the cap off. Every answer carries X-Request-Id.
  - errorHandler never takes a thrown `Error` for a failure, so a library error that carries a `kind` stays internal, and no thrown message, stack or cause reaches the body. A catalog without a kind falls back to `httpErrorCatalog` for it.
- **Depends on**: base (RateLimiter, LimitRule, Random, `errorCode` in `./node`), result, env (RuntimeMode), log, contract-kit (`./testing` only); hono 4.13.24+ or 5 (peer, `./hono` only; the suite passes on 4.13.24 and 5.0.1); zod (peer).
- **Injected seams**: Random (request ids); the peer address source (`peerOf` from `./node` on node:http); the trusted-proxy list; the origin expectation and pinned hosts; base's RateLimiter, which carries its own Clock; the `ambientCredential` callback (answered by auth); the per-route embed resolver; `runWithContext` (log/context's `withLogContext`, which binds the request id). The package declares no `keel.seams`.
- **Conformance kit**: the limiter's behaviour is base's `rateLimiterContract`. `./testing` ships the address and origin tables as data and as contracts (`clientAddressContract`, contract id `client-address`, and `originContract`, contract id `origin`), so a wrapper or a second binding can run them. The middleware's own cases check 429 with Retry-After in whole seconds, rounded up and at least 1. Table tests cover:
  - addresses: spoofed left hops, an untrusted peer with XFF, v4-mapped addresses, zone ids, embedded-IPv4 /64;
  - origins: Sec-Fetch-Site first, same-site refusal for sibling subdomains, Origin and Referer fallback, one listed host riding into another, http-to-https behind TLS, the loopback allowance only when armed, a forged allowance ignored;
  - embed: an unlisted origin and `Origin: null` give 403, Vary is always set (refusals included), no answer carries Access-Control-Allow-Credentials, a request without an Origin is allowed only with allowNoOrigin, and the request's own origin only with allowSameOrigin;
  - `./node`: bodiless POST, PUT, PATCH and DELETE through guard on a real loopback server, the cap answering 413, hostile Hosts, TRACE, HEAD, the https URL of a TLS socket, and a client that leaves.
- **Lineage**:
  - mobile-code `server/src/account/http-util.ts:81-205`, `rate-limit.ts`, `dev-bypass.ts` isLoopbackOrigin: keeps the BlockList CIDR walk, boot failure on a bad entry, /64 widening with the IPv4 tail, and the any-port loopback origin in dev. It fixes the module-level `setTrustedProxies` and the IncomingMessage types. Its limiter's fail-closed key cap and reserve-then-refund live in base's RateLimiter.
  - Designed new: origin is compared with the request's own host, same-site is refused because sibling apps can share a registrable domain, and non-JSON bodies get 415. The rightmost XFF is never trusted without a trusted peer, and /64 widening handles an embedded IPv4 tail.
  - nestfinder `apps/api/src/auth/same-origin.ts`, `routes.ts:78`: keeps the Sec-Fetch-Site fast path. Its boolean trust-proxy flag becomes a CIDR list.
  - Designed new: the embed allowlist is server-side and per embed, Vary: Origin is always set, and a GET without an Origin (a same-origin GET sends none) is allowed when the embed sets allowNoOrigin (`checkEmbed`, `embed()`).
  - Designed new: rate keys need no trusted hop counts and no regex IP parsing. The atomic multi-rule limiter is base's, shared with outbound callers.
  - Designed new: whether a request has a body is read from its framing headers first, because Node's fetch sends `content-length: 0` for a bodiless POST, PUT or PATCH but no framing header for a bodiless DELETE, while node:http adapters give every request but GET and HEAD a body stream.
  - timetracking `src/ui/security.ts` isAllowedHost: keeps the host pin against DNS rebinding. The hard-coded hosts become an option.
- **Not included**:
  - Trusted hop counts: CIDR only.
  - Generic credentialed CORS (hono/cors): `embed()` covers the embed case, and no app needs general credentialed CORS.
  - hono/csrf: it fires only for form content types.
  - A Redis or Postgres limiter: no deployment runs replicas, and base's contract makes one a drop-in.
  - Compression and CSP: app-specific.

### lifecycle

- **What it is**: The health contract reports build commit and version and classifies components as not_configured, ok or failed. Liveness and readiness are split. Shutdown turns readiness to 503 at once, waits a drain delay, then runs five ordered phases under a deadline; the hooks of one phase run together, and a failing hook never stops later phases. `PeriodicTask` is defined here once, and `lifecycle.every` registers a task on base.every and stops it first at shutdown. lifecycle handles only the server's own signals and drain, and starts no child processes (proc owns those).
- **Public surface**:
```ts
// ./build (neutral, no Node): the build identity shared by /health and the web shell
export interface BuildInfo { version: string; commit: string; builtAt?: string }
export const BUILD_FIELDS = ["commit", "version"] as const;   // BuildField
export const BuildFailures: Failures<{ build_unknown: { fields: BuildField[] } }> =
  defineFailures({ build_unknown: z.object({ fields: z.array(z.enum(BUILD_FIELDS)) }) });
export type BuildUnknown = FailureOf<typeof BuildFailures>;
export interface BuildVarNames { readonly commit?: string; readonly version?: string; readonly builtAt?: string }
export const DEFAULT_BUILD_VARS: Readonly<Required<BuildVarNames>>;   // BUILD_COMMIT, BUILD_VERSION, BUILD_TIME
export const UNKNOWN_BUILD_VALUE = "unknown";
/** Trimmed values; an unset, empty or "unknown" (any case) commit or version is build_unknown in production, naming every such field, and "unknown" elsewhere. A mode outside RUNTIME_MODES is an InvariantError. */
export function buildInfo(env: Readonly<Record<string, string | undefined>>, mode: RuntimeMode, names?: BuildVarNames): Result<BuildInfo, BuildUnknown>;
export const BUILD_META_NAME = "build-commit";
export function buildMetaTag(b: BuildInfo): string;   // <meta name="build-commit" content="…">, the commit escaped with base's escapeAttribute

// . (neutral)
export const COMPONENT_STATUSES = ["not_configured", "ok", "failed"] as const;   // ComponentStatus, ComponentStatusSchema
export interface Component { name: string; gatesReadiness: boolean; status(): ComponentStatus | Promise<ComponentStatus>; detail?(): Record<string, unknown> }
export const HEALTH_STATUSES = ["ok", "degraded", "draining"] as const;          // HealthStatus, HealthStatusSchema
export interface ComponentReport { status: ComponentStatus; gatesReadiness: boolean; detail?: Record<string, unknown> }
export interface HealthReport { status: HealthStatus; version: string; commit: string; startedAt: string; components: Record<string, ComponentReport> }
export const healthReportSchema: z.ZodType<HealthReport>;   // unknown fields are dropped, so older clients read newer reports
export function isReady(report: HealthReport): boolean;          // not draining, and no gating component failed
export function healthResponse(report: HealthReport): Response;  // the report as JSON, 200 when ready, else 503
export const SHUTDOWN_PHASES = ["unready", "stop-accepting", "close-connections", "flush", "close-resources"] as const;
export const ShutdownPhaseSchema: z.ZodType<ShutdownPhase>;
export const SHUTDOWN_SIGNALS = ["SIGTERM", "SIGINT"] as const;  // ShutdownSignal
export interface PeriodicTask { name: string; intervalMs: number; immediate?: boolean; run(signal: AbortSignal): Promise<void> }
export interface ProcessSurface { once(sig: ShutdownSignal, fn: () => void): void; exit(code: number): void }
export const ShutdownFailures: Failures<{ hooks_failed: { failed: string[] }; deadline_exceeded: { phase: ShutdownPhase } }> =
  defineFailures({ hooks_failed: z.object({ failed: z.array(z.string()) }),
    deadline_exceeded: z.object({ phase: ShutdownPhaseSchema }) });
export type ShutdownFailure = FailureOf<typeof ShutdownFailures>;
export interface Lifecycle {
  register(c: Component): void;
  /** base.every underneath: single-flight, errors logged, stopped in "unready" before anything else. */
  every(t: PeriodicTask): Cancel;
  onShutdown(phase: ShutdownPhase, name: string, fn: () => Promise<void> | void): boolean;   // false: refused, never runs
  health(): Promise<HealthReport>; liveness(): Response; readiness(): Promise<Response>;
  readonly draining: boolean;
  readonly deadlineMs: number;   // the configured bound, read back (serve sizes its close grace within it)
  shutdown(reason: string): Promise<Result<void, ShutdownFailure>>;   // a failing hook does not stop later phases
  installSignalHandlers(p: ProcessSurface): void;
}
export interface LifecycleOptions { build: BuildInfo; clock: Clock; logger?: Logger; drainDelayMs?: number; deadlineMs?: number; statusTimeoutMs?: number }
export function createLifecycle(o: LifecycleOptions): Lifecycle;
export const DEFAULT_DRAIN_DELAY_MS = 5_000;  export const DEFAULT_DEADLINE_MS = 10_000;  export const DEFAULT_STATUS_TIMEOUT_MS = 2_000;   // estimates

// ./hono (neutral): healthRoutes(l, paths?: HealthPaths): Hono   HealthPaths = { liveness?; readiness?; health? }
//   DEFAULT_HEALTH_PATHS: /healthz, /readyz, /health
// ./node (node): processSurface(): ProcessSurface
//   serve({ fetch, port, host, lifecycle, closeGraceMs?, clock?, logger? }: ServeOptions): Promise<{ port: number }>
//   DEFAULT_CLOSE_GRACE_MS = 5_000 (an estimate): close-connections waits that long (by default at most half of deadlineMs), then closes every connection;
//   a closeGraceMs at or above deadlineMs is logged as lifecycle.close_grace_exceeds_deadline
// ./testing/process (neutral): fakeProcess(): FakeProcess   (emit(sig), exits, ended: ProcessEnd, handlers(sig))
// ./testing (neutral): lifecycleContract, describeLifecycleConformance(make, api, o?)   LifecycleFactory = (o: LifecycleOptions) => Lifecycle
//   processContract, describeProcessConformance(make, api, o?)   ProcessHarness = (s: ProcessScenario) => Promise<ProcessOutcome>;
//   armScenario, fakeProcessHarness
```
- **Rules**:
  - A report is `draining` once shutdown has begun, else `degraded` when any component failed, else `ok`. Ready means not draining and no component that gates readiness failed; readiness and `/health` answer 200 when ready and 503 otherwise, and liveness is always 200. not_configured is healthy. A `status()` that throws, answers outside COMPONENT_STATUSES or exceeds `statusTimeoutMs` is failed. A component turning failed is logged at warn, a repeated failure at debug, a recovery at info. Answers are JSON with `Cache-Control: no-store`.
  - A component's `detail()` is reported as JSON carries it; one that throws, is async, is not a plain object or cannot be written as JSON is left out and logged.
  - `shutdown` turns readiness to 503 at once and waits `drainDelayMs` on the clock; periodic tasks keep running through it. The five phases then run in order under `deadlineMs`, which excludes the drain delay.
  - `unready` first stops every periodic task: timer cancelled, signal aborted, and every run in flight awaited, the run of a task cancelled through its own Cancel included. Then its hooks run. A run that ignores its signal holds unready until the deadline and no later phase runs; deadline_exceeded's log names the runs still going (`tasksRunning`).
  - The hooks of one phase start together and the phase ends when all have settled; keel packages that register hooks in the same phase rely on this. A hook that throws or rejects is logged and named in `hooks_failed`, and later phases still run. At the deadline the outcome is `deadline_exceeded` with the running phase, and no later phase starts.
  - Every call to `shutdown` returns the one outcome. A hook or task registered during the drain delay still runs. `onShutdown` returns false, logs and never runs the hook once its phase has begun or the deadline has passed; a task registered after the stop never runs (a no-op Cancel, logged). A component, or a hook name within one phase, registered twice is an invariant.
  - `installSignalHandlers` starts the shutdown on the first SIGTERM or SIGINT and exits 0 on success and 1 on any failure or at the deadline. Later signals of either kind are logged and ignored: each handler registers itself again, so only the exit or the deadline ends the process. Installing twice is an invariant.
  - `serve` resolves once listening; a listen error rejects and registers nothing. In stop-accepting it closes the listener and the idle connections. Once closing, a response with unsent headers goes out with `Connection: close`, and each connection a finishing response leaves idle is closed on the next turn. If the lifecycle refuses its close-connections hook, `serve` closes the server at once and rejects. A server error after listening is logged, not fatal. `clock` drives only the close grace.
- **Depends on**: base (Clock, every, sleep, withTimeout, systemClock; `escapeAttribute` for the build meta tag; `./testing/clock` in `./testing`), env (RuntimeMode, RUNTIME_MODES), log (`./testing/logger` in `./testing`), result, contract-kit (`./testing` only); zod (peer); hono (`./hono` only) and @hono/node-server (`./node` only), both optional peers.
- **Injected seams**: Clock (drain delay, deadline, status timeout and task cadence; serve's close grace takes its own); ProcessSurface (`keel.seams` is `["process"]`); components and periodic tasks registered by the app and by keel packages (auth maintenance, the pairing sweep, the push digest flush, event-log pruneAll, the approval-gate sweep).
- **Conformance kit**: `lifecycleContract` (contract id `lifecycle`) takes a factory with createLifecycle's signature and drives it with fakeProcess and base's fakeClock. It checks:
  - phase order after the drain delay, that the deadline starts after the drain delay, that the hooks of one phase start together, and that a failing hook does not stop later phases;
  - that the deadline exits 1, a clean shutdown on a signal exits 0, a failed hook on a signal exits 1, and readiness turns 503 when shutdown starts, before stop-accepting;
  - that a signal and repeated `shutdown` calls run one shutdown, and that later signals of either kind are ignored;
  - that hooks and tasks registered during the drain delay still run, and that a hook is refused and logged past the deadline;
  - that periodic tasks stop first (aborted and settled before any unready hook, a cancelled task's run in flight included), run through the drain delay, never run after the stop, never overlap, log their errors, and stop when cancelled;
  - that a not_configured component stays 200 while a configured but failed one gives 503, that a failed non-gating component is reported and stays ready, that a status that throws, hangs or answers nonsense is failed, and that a detail that throws, is async or cannot be written as JSON is left out.

  `processContract` (contract id `process`) runs scenarios through a harness that arms a fresh process with `armScenario`, delivers signals and reports which handlers ran and how the process ended: a handler runs once, a repeat finds none and ends the process, each signal has its own handler, exit ends with its code, and a signal without a handler ends the process. It runs against fakeProcess and against `processSurface()` in a child Node process.
- **Lineage**:
  - mobile-code `server/src/health.ts`, `http-server.ts:1431-1470` stop(), `web/src/runtime/pwa.ts:27`: keeps configured-and-failed distinct from not-configured, components that report but do not gate, the stop order, and a web build id from a meta tag. It fixes a payload welded to the product, the missing commit and readiness split, and hand-ordered stops. The meta tag now comes from the same BuildInfo.
  - Designed new: a signal is handled once, under a deadline, with an injectable process.
  - nestfinder `apps/api/src/server.ts` shutdown: keeps the exit code that reflects a close failure. It had no deadline and no drain delay.
  - Designed new: a keep-alive connection that goes idle after `server.close()` stays open until the client closes it (seen on Node 26, where shutdown then ran into its deadline), so serve sends `Connection: close` once closing and closes each connection a finishing response leaves idle.
  - Designed new: base.every passes no signal and does not await a running tick, so Lifecycle.every adds a signal per task and awaits runs in flight before the unready hooks.
- **Not included**: per-request database probes (flappy, and they miss failures that are permanent from boot); metrics endpoints (no consumer); further shutdown phases; spawning or supervising children (proc).

### push

- **What it is**: push owns the Web Push contract and the server side. The neutral root holds the payload type and schema, subscription parsing limited to known push services, the presence-report wire shape, the Presence store type and the env fragment. installable imports the root and owns everything that runs in the browser or service worker; its worker passes the payload's action objects to showNotification unchanged. `./server` resolves VAPID keys, sends, classifies results, applies presence suppression and runs the digest. `./durable` holds delivery steps that the app's job system schedules.
- **Public surface**:
```ts
// . (neutral)
export interface PushPayload<A extends string = string> { kind: string; title: string; body: string; url: `/${string}`;
  tag?: string; renotify?: boolean; actions?: readonly { action: A; title: string }[]; data?: Record<string, string> }
/** Each action must be in actionIds and carry a non-empty title; unknown actions are dropped. url is a same-origin path; renotify needs a tag. */
export function pushPayloadSchema<const A extends string>(actionIds: readonly A[]): z.ZodType<PushPayload<A>>;
export function payloadProblem(p: PushPayload): string | undefined;   // why pushPayloadSchema would refuse it, every action counted as known
export type { KeyFileSeam, KeyPair };   // types only, also from ./server
export const PUSH_PAYLOAD_MAX_BYTES = 3993;   // UTF-8 JSON bytes in one 4096-byte aes128gcm record
export interface PushSubscriptionInput { endpoint: string; p256dh: string; auth: string }
export const SubscriptionFailures: Failures<{ invalid_subscription: {}; invalid_endpoint: {}; unknown_push_service: {};
  invalid_keys: {} }> =
  defineFailures({ invalid_subscription: z.object({}), invalid_endpoint: z.object({}), unknown_push_service: z.object({}),
    invalid_keys: z.object({}) });
export type SubscriptionFailure = FailureOf<typeof SubscriptionFailures>;
export const DEFAULT_PUSH_SERVICE_SUFFIXES: readonly string[];   // FCM, Mozilla autopush, Apple, WNS
export const MAX_ENDPOINT_LENGTH = 2048;
export interface ParseSubscriptionOptions { extraHostSuffixes?: readonly string[]; allowLocal?: boolean }
/** toJSON or flat shape in, flat out. https:443 only, hostname under a known suffix (plus extras), P-256 key lengths;
 *  no IP literals, userinfo, fragment or whitespace. allowLocal admits a loopback host (isLoopbackHost) over https. */
export function parseSubscription(v: unknown, o?: ParseSubscriptionOptions): Result<PushSubscriptionInput, SubscriptionFailure>;
export function checkHostSuffixes(extra: readonly string[]): string[];   // normalised; a malformed suffix throws
export const presenceReportSchema: z.ZodType<{ tab: string; visible: boolean }>;   // body of the app's presence route; tab [\w.-]{1,128}, strict
export interface Presence { report(owner: string, tab: string, visible: boolean): Promise<void>; visible(owner: string): Promise<boolean> }
/** Two all-or-none groups: push (VAPID_SUBJECT, optional VAPID_KEY_FILE) and vapidKeys (VAPID_PUBLIC_KEY, secret VAPID_PRIVATE_KEY). */
export function pushEnv(prefix: string): EnvContract<PushEnvShape>;
export type PushEnvValues = InferEnv<PushEnvShape>;
export interface VapidSettings { subject: string; keyFile?: string; configured?: { publicKey: string; privateKey: Secret } }
/** undefined when nothing is set; keys without VAPID_SUBJECT, or VAPID_SUBJECT with neither keys nor VAPID_KEY_FILE, fail as env_invalid (a "missing" problem under prefix). */
export function vapidSettings(values: PushEnvValues, prefix: string): Result<VapidSettings | undefined, EnvFailure>;
export function isVapidPublicKey(text: string): boolean;  export function isVapidPrivateKey(text: string): boolean;
export function isVapidSubject(text: string): boolean;   // mailto: with an address, or https:

// ./server (node, web-push)
export const VAPID_SOURCES = ["config", "store", "generated", "ephemeral", "disabled"] as const;   // VapidSource
export interface KeyPair { publicKey: string; privateKey: string }
export interface Vapid { publicKey: string; privateKey: Secret; subject: string }
/** Generic in its write failure, so ./testing stays neutral. create: exclusive, 0600, never partly visible. */
export interface KeyFileSeam<W extends FailureBase = FailureBase> { read(path: string): Result<string, ReadFailure>;
  create(path: string, text: string): Result<"created" | "exists", W>; write(path: string, text: string): Result<void, W> }
export function nodeKeyFile(): KeyFileSeam<FileFailure>;   // env/node's secret-file reader, file-store's writeFileAtomicSync and createFileAtomicSync (0600)
export interface ResolveVapidOptions extends VapidSettings { fs?: KeyFileSeam<FileFailure>; generate?: () => KeyPair; logger?: Logger }
export function resolveVapid(o: ResolveVapidOptions): { vapid?: Vapid; source: VapidSource };
  // generated key created exclusively 0600; bad subject, key or mismatched pair throws; disabled warns
export function vapidComponent(source: VapidSource, name?: string): Component;   // lifecycle's Component; never gates readiness; ephemeral is failed, disabled not_configured
export const URGENCIES = ["very-low", "low", "normal", "high"] as const;   // Urgency
export const SendFailures: Failures<{ rejected: { status: number; retryable: boolean; retryAfterMs?: number }; timeout: {};
  network: { code?: string }; certificate: { code: string } }> =
  defineFailures({ rejected: z.object({ status: z.number(), retryable: z.boolean(), retryAfterMs: z.number().int().nonnegative().exactOptional() }),
    timeout: z.object({}), network: z.object({ code: z.string().exactOptional() }), certificate: z.object({ code: z.string() }) });
export type SendFailure = FailureOf<typeof SendFailures>;
export type SendResult = Result<"sent" | "gone", SendFailure>;
export interface SendOptions { ttlS?: number; urgency?: Urgency; topic?: string }
export interface PushTransport { send(to: PushSubscriptionInput, p: PushPayload, o?: SendOptions): Promise<SendResult> }
export function checkSendOptions(o: SendOptions | undefined): void;   // ttlS, urgency, topic; a malformed one throws
export function isRetryable(e: SendFailure): boolean;   // timeout, network, or a retryable status
/** What every transport runs first: options, re-vetting (a refused stored subscription is "gone"), payloadProblem (rejected 400), the 413 size cap. */
export function vetSend(to: PushSubscriptionInput, p: PushPayload, o: SendOptions | undefined, vetting: ParseSubscriptionOptions,
  logger?: Logger): { ok: true; to: PushSubscriptionInput } | { ok: false; result: SendResult };
export interface WebPushLib { sendNotification(sub: { endpoint: string; keys: { p256dh: string; auth: string } }, payload: string,
  o: { vapidDetails: { subject: string; publicKey: string; privateKey: string }; TTL: number; urgency: Urgency; topic?: string;
    timeout: number; signal: AbortSignal }): Promise<WebPushAnswer> }
export interface WebPushAnswer { statusCode: number; retryAfter?: string }
export function webPushLib(): WebPushLib;   // web-push's generateRequestDetails; posts on a connection of its own and answers on the status line, never reading the body
export const DEFAULT_SEND_TIMEOUT_MS = 15_000;  export const DEFAULT_TTL_S = 86_400;
/** vetSend before every send; the deadline aborts the request. */
export function webPushTransport(v: Vapid, o?: ParseSubscriptionOptions & { timeoutMs?: number; lib?: WebPushLib; clock?: Clock;
  logger?: Logger }): PushTransport;   // WebPushTransportOptions
export interface SubscriptionStore { upsert(owner: string, deviceId: string, s: PushSubscriptionInput): Promise<void>;
  remove(owner: string, deviceId: string): Promise<void>;
  list(owner: string): Promise<{ deviceId: string; subscription: PushSubscriptionInput }[]>;
  noteResult(owner: string, deviceId: string, r: SendResult, at: number): Promise<void> }
export function memoryPresence(o: { clock: Pick<Clock, "now">; windowMs?: number; maxTabsPerOwner?: number }): Presence; // single-process
export const DEFAULT_PRESENCE_WINDOW_MS = 45_000;  export const DEFAULT_MAX_TABS_PER_OWNER = 50;
export interface NotifyOutcome { devices: number; delivered: number; gone: number; failed: number; retryable: number; skipped: boolean;
  storeFailed: boolean; retryAfterMs?: number }   // retryAfterMs: the longest Retry-After among the retryable failures
export interface NotifyOptions extends SendOptions { evenIfVisible?: boolean }
export interface Notifier { send(owner: string, p: PushPayload, o?: NotifyOptions): Promise<NotifyOutcome> }
export const DEFAULT_PRESENCE_TIMEOUT_MS = 2_000;  export const DEFAULT_STORE_TIMEOUT_MS = 5_000;
export function createNotifier(o: { transport: PushTransport; store: SubscriptionStore; presence?: Presence;
  presenceTimeoutMs?: number; storeTimeoutMs?: number; clock?: Clock; logger?: Logger }): Notifier;   // NotifierOptions; a timeout that is not positive and finite throws
/** Coalesces near-simultaneous messages (iOS ignores tag collapse); groupKey carries every grouping dimension. */
export function createDigest<M>(o: { windowMs: number; clock: Clock; dedupeKey(m: M): string; groupKey(m: M): string | undefined;
  render(g: readonly M[]): PushPayload; deliver(p: PushPayload, group: DigestGroup<M>): Promise<void>; logger?: Logger }): Digest<M>;
export interface DigestGroup<M> { key: string | undefined; messages: readonly M[] }
export interface Digest<M> { add(m: M): void; flush(): Promise<void> }

// ./durable (neutral; steps only, the app's job system schedules deliver)
export interface PushJob { id: string; owner: string; payload: PushPayload; send?: SendOptions; createdAt: number; attempt: number }   // attempt: claims so far, 1 on the first, and the claim's token
/** sent and failed change nothing once a later claim holds the job and answer false; a finished job stays finished. */
export interface PushJobStore { claim(id: string, leaseS: number): Promise<PushJob | "unknown" | null>; sent(id: string, attempt: number): Promise<boolean>;
  failed(id: string, attempt: number, nextAt: number | null): Promise<boolean> }   // "unknown": no job has the id
export const DROP_REASONS = ["max_age", "max_attempts", "refused"] as const;  export type DropReason = (typeof DROP_REASONS)[number];
export const DurableFailures: Failures<{ retry: { nextAt: number }; dropped: { reason: DropReason }; unknown_job: {} }> =
  defineFailures({ retry: z.object({ nextAt: z.number() }), dropped: z.object({ reason: z.enum(DROP_REASONS) }), unknown_job: z.object({}) });
export type DurableFailure = FailureOf<typeof DurableFailures>;
export const DEFAULT_PUSH_BACKOFF: BackoffPolicy;   // 30 s doubling to 5 min, equal jitter, maxAttempts 4
export const DEFAULT_LEASE_S = 60;  export const DEFAULT_MAX_AGE_MS: number;   // 24 h
export function createDurableDelivery(o: { jobs: PushJobStore; notifier: Notifier; clock: Clock; random: Random;
  backoff?: BackoffPolicy; leaseS?: number; maxAgeMs?: number; logger?: Logger }):
  { deliver(id: string): Promise<Result<DeliverOutcome, DurableFailure>> };   // DurableDeliveryOptions, DurableDelivery
export const DELIVER_OUTCOMES = ["sent", "no_devices", "skipped", "duplicate"] as const;   // DeliverOutcome

// ./testing/push-transport fakePushTransport(script?, vetting?)  ./testing/subscription-store memorySubscriptionStore()
// ./testing/presence memoryPresence re-export  ./testing/push-job-store memoryPushJobStore({ clock })
// ./testing/key-file (node) memoryKeyFile({ files?, writable?, unreadable? })  ./testing/web-push-lib fakeWebPushLib()
// ./testing: subscriptionStoreContract, presenceContract, pushTransportContract, pushJobStoreContract, keyFileContract,
//   describe*Conformance, exampleSubscription, examplePayload, sizedPayload
```
- **Rules**:
  - parseSubscription refuses an endpoint over `MAX_ENDPOINT_LENGTH` characters or holding whitespace or control characters (the URL parser would drop them silently), and a trailing-dot host. A host matches a suffix when it equals it or ends with a dot and the suffix. The parser checks the encoding shape of p256dh (65 bytes starting with 0x04) and requires 16 bytes for auth. It refuses overlong key text before decoding.
  - A push service's status is classified once: 2xx sent; 404 and 410 gone; 408, 429 and 5xx retryable; any other status a permanent refusal. A retryable refusal carries the service's Retry-After as `retryAfterMs`. The status line is the answer: the body is never awaited, so a 201 with a slow body is sent, not timeout. No answer within `timeoutMs` is `timeout` and aborts the request; a TLS certificate node refuses is `certificate` with node's code, and permanent; any other socket error, or a lib that throws, is `network`, with node's code when there is one.
  - Every transport runs `vetSend` first: a malformed option throws, a stored subscription that fails parseSubscription with the transport's own options is `gone` (logged by host only), a payload rejected by payloadProblem with every action counted as known (renotify without a tag, a url that is not a same-origin path, an empty kind, tag or action title) is `rejected` 400, and a payload over `PUSH_PAYLOAD_MAX_BYTES` is `rejected` 413; both refusals are permanent. Narrowing `extraHostSuffixes` or turning off `allowLocal` therefore removes the rows that relied on them at their next send.
  - The notifier skips an owner with a visible tab unless `evenIfVisible`; a presence error, or no presence answer within `presenceTimeoutMs`, fails open. Every SubscriptionStore call is bounded by `storeTimeoutMs`: a list that fails or stalls ends the send with `storeFailed` and nothing sent; a noteResult or remove that does is logged and the send goes on. send never rejects for a failing seam. It sends to every device in parallel, notes every outcome, a gone one before it removes the device, and logs owner, device and host, never an endpoint path or a payload. An InvariantError is rethrown, never counted as failed.
  - resolveVapid takes, in order, the configured pair, the key file, a generated pair created in the key file, a generated pair kept in memory when it cannot be persisted (`ephemeral`), and `disabled` when neither keys nor a key file are given. A public key must be derived from its private key. A corrupt or mismatched key file is replaced; a file that exists but cannot be read is never overwritten. When several processes create the file at once, every one ends up with the pair on disk. `ephemeral` is logged as a warning; vapidComponent reports it as a failed component that does not gate readiness.
  - The digest window runs from the first pending message; a later one does not move it. Groups are never merged, and a failed render (`push.digest_render_failed`) or delivery (`push.digest_deliver_failed`) is logged with the group's key and size, without losing the others; deliver receives the group's key and messages with the payload. `flush` waits for every batch under way.
  - Durable delivery: `unknown_job` when no job has the id; `duplicate` when another claim holds the job or it is done, or when this claim's lease was lost before its ending was persisted; `skipped` when the owner had a visible tab; `sent` when a device took it; `no_devices` when the owner had no subscription left to take it (none, or every one gone); `dropped` with `refused` at once when every failure was permanent (a refused certificate included), with `max_age` without a send once the job is older than `maxAgeMs`, and with `max_attempts` once the policy is spent; otherwise, also when the store failed, `retry` with the persisted `nextAt`, never sooner than a push service's Retry-After. The TTL sent is capped by what is left of the max age. The lease must outlast one notifier send; sends are not bounded by it. Listing due ids is the app's own query (not finished, due time reached, no live lease), not part of PushJobStore.
- **Depends on**: base (Clock, Random, BackoffPolicy, backoffDelay, checkBackoffPolicy, withTimeout, `decodeBase64url`), result, env (Secret, the env fragment, ReadFailure, `./node`'s secret-file reader), log, http-guard (`isLoopbackHost`, `isIpLiteral`), file-store (`writeFileAtomicSync`, `createFileAtomicSync`, `FileFailure`; `./server` and `./testing/key-file` only, an optional peer), lifecycle (the `Component` type for `vapidComponent`; `./server` only, an optional peer), contract-kit (`./testing` only); web-push (`./server` only, an optional peer); zod (peer).
- **Injected seams**: PushTransport; SubscriptionStore; PushJobStore; Presence; the key-file seam (KeyFileSeam, with a contract) and the key generator; WebPushLib (keel's own type of web-push's sendNotification, with a fake but no contract of its own: the push-transport contract runs through webPushTransport over it); Clock and Random; the app's payload rendering and copy. `keel.seams` is `["subscription-store", "presence", "push-transport", "push-job-store", "key-file"]`. The app registers `digest.flush` with `lifecycle.every` and as a flush-phase hook.
- **Conformance kit**: `subscriptionStoreContract`, `presenceContract`, `pushTransportContract` (run against fakePushTransport and against webPushTransport over a fake WebPushLib; its fixture is a real P-256 point, so an encrypting transport passes too), `pushJobStoreContract` (one winner among concurrent claims, "unknown" for an unknown id, lease expiry, nextAt gating, stale claims ignored and answered false) and `keyFileContract` (run against memoryKeyFile and nodeKeyFile). The push-transport contract also refuses payloads the worker's schema refuses (400). Tests use fakePushTransport with scripted 201, 404, 410, 429 and 5xx answers, a Retry-After, `network`, `certificate` and `timeout`. They check:
  - gone removes the subscription, and a visible owner is skipped;
  - the digest dedupes per key and never merges groups;
  - durable delivery has a single winner under concurrent claim, drops after max age, drops a push every device refused for good without a retry (`refused`), caps the TTL by what is left of the max age, backs off per BackoffPolicy through backoffDelay (the schedule is persisted, so it does not wait in process), and drops with `max_attempts` once `maxAttempts` deliveries, the first included, have failed;
  - parseSubscription refuses IP literals in every form, http, other ports, userinfo, look-alike suffixes, unknown hosts and bad key lengths, and the transport refuses them again before every send;
  - a payload of exactly `PUSH_PAYLOAD_MAX_BYTES` is sent and one byte more is refused, also when only its UTF-8 form overruns;
  - pushPayloadSchema checks string ids and titles, refuses blank titles for known ids, drops unknown actions and strips extra fields. The sender uses payloadProblem with every action counted as known and sends the original JSON. A stalled Presence times out and the push is sent; webPushLib answers on the status line of a 201 whose body never ends;
  - resolveVapid falls back through config, file, generated, ephemeral and disabled, and never logs the private key;
  - webPushTransport with the real web-push against a closed loopback port encrypts, signs and answers `network`.
- **Lineage**:
  - mobile-code `server/src/vapid-store.ts`, `push-broker.ts`, `push-digest.ts`, `account/frame-check.ts`: keeps the VAPID key persisted on a volume, presence ref-counted per tab, the iOS digest, the collapse tag carrying every dimension, pairing pushes that never carry the code, and flush on shutdown. It fixes in-memory subscriptions on a floating deviceId, the missing retryable notion and unvetted endpoints. The suffix allowlist closes the internal-resolution hole.
  - Designed new: sends are classified under a timeout, keys are length-checked, durable delivery uses a 60 s claim lease, backoff and a 24 h max age, and the presence window is 45 s. Designed new: delivery has no domain repository or sweep scheduler of its own, and a partial VAPID config never disables push silently. Designed new: the endpoint is vetted again before every send, so stored rows never bypass the allowlist, and the payload is capped at one 4096-byte record. Designed new: a refused stored subscription is removed, a VAPID pair must match, a missing key file is created exclusively, and job endings carry their claim.
- **Not included**: the service-worker push and notificationclick handlers, browser opt-in and the presence reporter (installable); native APNs and FCM (nobody sends native push); a delivery scheduler (the app's job system); notification copy.

### auth

- **What it is**: Accounts and one session model for small private apps. The neutral root works on `Request` and `Headers`, and `authenticate(request)` is the entry every adapter mounts. Every credential is a 32-byte opaque token stored only as its sha256 in one sessions table: browser cookies, native bearers, paired devices and agent capability tokens. They differ by method, carrier, audience and a per-method `SessionPolicy` with rolling and absolute lifetimes.

  The root exports `authEnv(prefix)` for the optional bootstrap identifier and secret password. Accounts, sessions and links use versioned rows with conditional writes and deletes. An account epoch invalidates prior sessions and links on password change or disable. Each magic link occupies a unique slot per normalized identifier. Claim signup requires an explicit signup role when multiple roles are configured. The polling store holds a hashed ticket and an approval. Only collection mints the bearer.

  auth also covers:
  - argon2id passwords, verified through an injected `AuthCrypto`;
  - a three-tier login limiter;
  - magic links with a polling handoff, and single-use loopback links;
  - stateful, audience-bound capability tokens that die with their parent session;
  - idempotent bootstrap with a lockout check, and an operator CLI;
  - a type-enforced dev bypass.

  `credentialPolicy` is a required option. The package supports Node 22.18 with an injected AuthCrypto. The `./node` adapter checks for native Argon2id and requires Node 24.7 or later.
- **Public surface**:
```ts
// . (neutral)
export const AUTH_METHODS = ["password", "passkey", "magic_link", "loopback_link", "dev_bypass", "device", "capability"] as const;
export const CARRIERS = ["cookie", "bearer"] as const;
export interface SessionPolicy { idleTtlMs: number | null; absoluteTtlMs: number | null; touchThrottleMs: number }
export interface ValidSession<R extends string> { accountId: string; sessionId: string; role: R; method: AuthMethod; carrier: Carrier;
  audience: string | null; parentSessionId: string | null }
export const LoginFailures: Failures<{ invalid_credentials: {}; rate_limited: { retryAfterMs: number }; password_disabled: {};
  account_disabled: {}; link_invalid: {} }> =
  defineFailures({ invalid_credentials: z.object({}), rate_limited: z.object({ retryAfterMs: z.number() }),
    password_disabled: z.object({}), account_disabled: z.object({}), link_invalid: z.object({}) });
export type LoginFailure = FailureOf<typeof LoginFailures>;
export const AuthFailures: Failures<{ unauthenticated: { reason: "none" | "unknown" | "expired" | "revoked" };
  ambiguous_auth: {}; wrong_audience: {}; no_access: {} }> =
  defineFailures({ unauthenticated: z.object({ reason: z.enum(["none", "unknown", "expired", "revoked"]) }),
    ambiguous_auth: z.object({}), wrong_audience: z.object({}), no_access: z.object({}) });
export type AuthFailure = FailureOf<typeof AuthFailures>;
export interface AuthCrypto { hashPassword(p: Secret): Promise<string>; verifyPassword(p: Secret, phc: string): Promise<{ ok: boolean; needsRehash: boolean }>; hashToken(t: string): string }
export type CookieScope = { kind: "host" } | { kind: "domain"; domain: string } | { kind: "loopback" };
export function sessionCookieSpec(o: { baseName: string; scope: CookieScope; alsoClear?: readonly CookieScope[] }): CookieSpec; // host adds __Host-
export declare class DevBypass { private constructor(); readonly accountId: string }
export function armDevBypass(o: { mode: RuntimeMode; bindHost: string; cookie: CookieSpec; publicOrigin?: string; accountId: string }): Result<DevBypass, BypassRefused>;
export function createAuth<const R extends string>(o: {
  roles: readonly R[]; stores: AuthStores; crypto: AuthCrypto; limiter: RateLimiter; clock: Clock; random: Random; logger?: Logger;
  sessions: { default: SessionPolicy; byMethod?: Partial<Record<AuthMethod, SessionPolicy>>; bearerPrefix?: string };
  credentialPolicy: { passwordAfterPasskey: "allow" | "refuse"; recovery: boolean };
  http: { cookie: CookieSpec; bearerOnlyHosts?: readonly string[]; audienceOf?(req: Request): string | null; devBypass?: DevBypass };
  normalizeIdentifier?(raw: string): string | null; resolveRole?(a: Account<R>, c: { audience: string | null }): R | null | Promise<R | null>;
  magicLinks?: { ttlMs: number; maxLivePerIdentifier: number; signup: "off" | "claim"; signupRole?: R; handoffs?: HandoffStore }; loginLimits?: LoginLimits;
}): Auth<R>;
export interface Auth<R extends string> {
  authenticate(req: Request, o?: { touch?: boolean }): Promise<Result<ValidSession<R>, AuthFailure>>;
  ambientCredential(req: Request): boolean;                      // answers http-guard
  validateImportedBearer(token: Secret): Promise<Result<ValidSession<R>, AuthFailure>>; // checks an unprefixed configured token without touching the session
  validate(token: string, o?: { touch?: boolean; audience?: string | null }): Promise<Result<ValidSession<R>, AuthFailure>>;
  loginWithPassword(i: { identifier: string; password: Secret; rateKey: string; carrier: Carrier; audience?: string; label?: string }): Promise<Result<Minted<R>, LoginFailure>>;
  mintSession(accountId: string, i: { method: AuthMethod; carrier: Carrier; audience?: string; label?: string; importToken?: Secret }): Promise<Minted<R>>;
  revoke(accountId: string, sessionId: string): Promise<boolean>;   // cascades to child capabilities
  revokeAll(accountId: string, o?: { except?: string }): Promise<string[]>; listSessions(accountId: string): Promise<SessionSummary[]>;
  accounts: AccountsApi<R>;  // create -> Result (identifier_taken | invalid_identifier | unknown_role); ensure (rehash only on change, revoke all); setPassword; setRole; disable; list
  capabilities: { mint(parent: ValidSession<R>, i: { audience: string; ttlMs?: number; label?: string }): Promise<string> };
  magicLinks: MagicLinksApi<R>;  // issue (decoy ticket when refused), redeem, poll (handed over once)
  loopbackLinks: { issue(accountId: string, ttlMs?: number): Promise<string>; redeem(token: string, carrier: Carrier): Promise<Result<Minted<R>, LoginFailure>> };
  maintenance(): PeriodicTask; lockoutCheck(): Component;
}
// ./node: nodeAuthCrypto({ maxConcurrent?, legacy?: LegacyVerifier[] }) (argon2id PHC, OWASP params), scryptLegacy
// ./hono: mount(auth) sets the session var, clears cookies on wrong_audience and no_access; requireSession(); requireRole(...); authRoutes(auth)
// ./pg: pgAuthStores(db: Queryable, o?: { schema?; run?: PgScope }), authPgMigrations(schema?), AUTH_TABLES
// ./stores/sqlite: openAuthDatabase(options, clock?), sqliteAuthStores(db, clock?), authSqliteMigrations
// ./cli runAuthCli(auth, argv, io)  ./contract zod wire schemas  ./browser createAuthClient({ baseUrl, fetch: FetchLike })
// ./testing/auth-stores memoryAuthStores()  ./testing/auth-crypto fakeAuthCrypto()  ./testing/handoff-store memoryHandoffStore(capacity?)
// ./testing: authStoresContract, authCryptoContract, handoffStoreContract, describe*Conformance
```
- **Depends on**: base (RateLimiter), result, env, log, http-guard, lifecycle (PeriodicTask, Component), pg-kit (Queryable, `./pg` only), sqlite-kit (`./stores/sqlite` only; openDatabase returning `Result<DatabaseSync, OpenFailure>`, whose short-lived `busy` kind the stores retry, and migrate returning `Result<{from, to}, MigrateFailure>`), contract-kit (`./testing` only); hono (peer, `./hono` only); zod (peer).
- **Injected seams**:
  - AuthStores, HandoffStore (an in-memory default at the root), base's RateLimiter and AuthCrypto;
  - Clock, Random and Logger;
  - roles, resolveRole and normalizeIdentifier;
  - the per-request audience resolver;
  - PgScope, the run hook for row-level security;
  - magic-link delivery, which is the app's job.
- **Conformance kit**: `authStoresContract` runs against memory, sqlite, pg and any app adapter. It covers:
  - only the hash is stored;
  - rolling expiry on lastUsedAt, the absolute cap, per-method policies (including a null idle time for devices) and a throttled touch;
  - wrong_audience on mismatch;
  - a capability is revoked with its parent, a foreign revoke returns false, and revokeAll honours `except`;
  - a disabled account kills its sessions;
  - magic links are reusable until expiry, with a live-link cap;
  - loopback links are single-use under concurrent redeem.

  The stores contract checks hashed handoff tickets and decoys. `handoffStoreContract` checks capacity, expiration and one-time delivery. `authCryptoContract` checks token digests and password verification. Pure tests cover PHC bounds, dummy verify, scrypt rehash, ensure rehashing only on change, the armDevBypass refusal table, cookie scopes with clear-both, and bearer-only hosts.
- **Lineage**:
  - mobile-code `server/src/account/auth-service.ts:155-350`, `http-auth.ts:520-545`, `account/index.ts:100-155`, `dev-bypass.ts`: keeps sha256 at rest, the rolling plus absolute TTL, the 60 s touch throttle, `touch:false` re-checks, passkey-retires-password with recovery, the parent-domain cookie cleared under both scopes, bootstrap upsert, and the lockout warning. It fixes the single account, the native argon2 addon, a 999-line store, the header-rewriting bypass and the cookie name kept in module state. Its node:http server mounts the root API through http-guard/node.
  - Designed new: magic links are hashed and reusable (at most 3 live), the installed-app handoff uses a decoy, bearers carry a prefix with a sliding lifetime, sessions are bound to the client host, roles can come from a list the app supplies, and an app host can be bearer-only. Sessions live in one table with an audience; copy and prefixes come from the app.
  - nestfinder `packages/db/src/password.ts`, `auth/rate-limit.ts`, `session.ts`, `agent/cap.ts`: keeps node:crypto argon2id, dummyVerify, the three-tier limiter with success refund and __Host- Lax cookies. It drops the fixed 30-day TTL. The HMAC-signed cookie is dropped after one release of dual read. Stateless HMAC caps become stateful capability sessions.
  - timetracking `src/runtime/ui-secret.ts`, `src/ui/security.ts`: keeps the CLI-minted login link and the long-lived cookie. Its stateless 400-day HMAC cookie becomes a loopback link with its own policy against the sqlite store.
  - Designed new: a password change revokes sessions, and hashes from an injected legacy verifier are rehashed on login.
- **Not included**:
  - OAuth and OIDC, and a platform login proxy: no consumer, and the app needs per-person identity.
  - Signup UI and email verification.
  - TOTP and SMS factors: passkeys are the strong factor.
  - Stateless signed sessions or capabilities: they cannot be revoked one at a time.
  - Tenancy beyond the audience string and resolveRole.
  - Universal-link association files.
  - Credential-entry screens: product code built from primitives.

### auth-passkey

[Package guide](../../packages/auth-passkey/README.md). The Hono entry uses http-guard for origin and bounded JSON checks. The browser helpers take a base URL and injected fetch. Registration is session-bound. Discoverable login checks the signed credential and matches its user handle against the stored account. Defaults are 256 challenges per kind, two minutes per challenge and ten login attempts per minute per rate key. Supply a shared limiter and challenge store across workers. The session validator in auth enforces retirement on password sessions and their child grants, with the recovery exception.

- **What it is**: WebAuthn passkey enrolment and discoverable login for apps with several accounts. It wraps @simplewebauthn behind an injectable `WebAuthnLib`. Challenge stores are bounded per kind, and the module applies auth's credential policy. It ships its own Postgres and SQLite migrations, so an app without passkeys gets no passkey tables.
- **Public surface**:
```ts
// . (neutral)
export interface PasskeyStore {
  insert(i: { accountId: string; credentialId: string; publicKey: Uint8Array; counter: number; transports?: string[]; label?: string; createdAt?: number }): Promise<string>;
  findByCredentialId(id: string): Promise<StoredPasskey | null>; listForAccount(accountId: string): Promise<StoredPasskey[]>;
  updateCounter(id: string, counter: number, usedAt: number): Promise<void | boolean>; remove(i: { id: string; accountId: string }): Promise<boolean>;
}
export interface ChallengeStore { put(kind: ChallengeKind, id: string, c: PendingChallenge): Promise<void>; take(kind: ChallengeKind, id: string): Promise<PendingChallenge | null> }
export function memoryChallengeStore(o: { maxPendingPerKind: number; clock: Pick<Clock, "now"> }): ChallengeStore;  // single-process
export interface WebAuthnLib { /* the four @simplewebauthn/server ceremony functions */ }
export const EnrollFailures: Failures<{ not_allowed: {}; expired: {}; invalid: {} }> =
  defineFailures({ not_allowed: z.object({}), expired: z.object({}), invalid: z.object({}) });
export type EnrollFailure = FailureOf<typeof EnrollFailures>;
export const PasskeyRevokeFailures: Failures<{ not_allowed: {}; not_found: {} }> =
  defineFailures({ not_allowed: z.object({}), not_found: z.object({}) });
export type PasskeyRevokeFailure = FailureOf<typeof PasskeyRevokeFailures>;
export interface Passkeys<R extends string> {
  startRegistration(s: ValidSession<R>): Promise<Result<{ challengeId: string; options: CreationOptionsJSON }, NotAllowed>>;
  finishRegistration(s: ValidSession<R>, challengeId: string, r: RegistrationResponseJSON, label?: string): Promise<Result<{ passkeyId: string }, EnrollFailure>>;
  startLogin(): Promise<{ challengeId: string; options: RequestOptionsJSON }>;
  finishLogin(i: { challengeId: string; response: AuthenticationResponseJSON; carrier: Carrier; rateKey: string; audience?: string; label?: string }):
    Promise<Result<Minted<R>, LoginFailure>>;
  list(accountId: string): Promise<{ id: string; label: string | null; createdAt: number; lastUsedAt: number | null }[]>;
  revoke(s: ValidSession<R>, id: string): Promise<Result<void, PasskeyRevokeFailure>>;
}
export function createPasskeys<R extends string>(auth: Auth<R>, store: PasskeyStore, o: { rpId: string; rpName: string;
  origins: readonly string[]; webauthn: WebAuthnLib; clock: Clock; random: Random; challengeTtlMs?: number;
  challenges?: ChallengeStore; userVerification?: "required" | "preferred" }): Passkeys<R>;
// ./server: simpleWebAuthnLib (@simplewebauthn/server)   ./hono: passkeyRoutes(passkeys, o)
// ./browser: passkeySupported(); enrollPasskey(client, label?); loginWithPasskey(client)   (@simplewebauthn/browser, Result-typed)
// ./pg: pgPasskeyStore(db, o?), passkeyPgMigrations   ./stores/sqlite: sqlitePasskeyStore(db), passkeySqliteMigrations   ./contract: zod ceremony bodies
// ./testing/webauthn fakeWebAuthn()  ./testing/passkey-store memoryPasskeyStore()  ./testing: passkeyStoreContract, describePasskeyStoreConformance
```
- **Depends on**: auth, base, result, log, pg-kit (`./pg` only), sqlite-kit (`./stores/sqlite` only), contract-kit (`./testing` only); @simplewebauthn/server (`./server`), @simplewebauthn/browser (`./browser`); zod (peer). Its `./pg` and `./stores/sqlite` import Queryable, Migration and SqliteMigration directly, not through auth.
- **Injected seams**: PasskeyStore, ChallengeStore, WebAuthnLib, Clock, Random, and the relying-party settings.
- **Conformance kit**: `passkeyStoreContract` covers counter updates and a foreign-account removal returning false, against memory, sqlite and pg. Policy tests use fakeWebAuthn:
  - the first passkey is allowed from a password session, and later ones need a passkey session unless recovery is on;
  - with `refuse`, password sessions die on the next validate;
  - a flood of one challenge kind never evicts the other;
  - challenges are single-use and expire.
- **Lineage**: mobile-code `server/src/account/auth-service.ts:396-556`, `web/src/runtime/auth.ts`. It keeps injectable WebAuthn, per-kind challenge caps, single-use expiring challenges, the counter update, password re-enabled when the last passkey is deleted, and the browser outcome type. It fixes the single account, `allowCredentials` listing one account's keys, and the hard-coded rpName. Login is now discoverable.
- **Not included**: attestation verification (attestation type `none`); conditional-UI tuning beyond @simplewebauthn/browser.

### auth-pairing

- **What it is**: Pairs a headless device, such as a daemon or CLI, with an account by comparing codes. The server stores only the code's hash, caps attempts, and keeps requests across restarts. On approval it mints an ordinary auth session with method `device` and carrier `bearer`, revokes the session of any device it replaces, persists, and then hands the token over once. Devices are auth sessions, so revocation, listing and `touch:false` re-checks come from auth.
- **Public surface**:
```ts
// . (neutral)
export const PAIRING_CLOSE_REASONS = ["declined", "expired", "capacity", "unavailable"] as const;
export const REPLACES = ["active", "revoked"] as const; export type Replaces = (typeof REPLACES)[number] | null;
export const DEVICE_SOURCES = ["paired", "configured"] as const;
export const PairingFailures: Failures<{ invalid_code: {}; not_found: {}; gone: {}; owned_elsewhere: {}; invalid_name: {} }> =
  defineFailures({ invalid_code: z.object({}), not_found: z.object({}), gone: z.object({}), owned_elsewhere: z.object({}),
    invalid_name: z.object({}) });
export type PairingFailure = FailureOf<typeof PairingFailures>;
export const PairingRequestFailures: Failures<{ capacity: {}; rate_limited: { retryAfterMs: number } }> =
  defineFailures({ capacity: z.object({}), rate_limited: z.object({ retryAfterMs: z.number() }) });
export type PairingRequestFailure = FailureOf<typeof PairingRequestFailures>;
export interface PairingChannel { send(token: string): void; close(reason: PairingCloseReason): void; isOpen(): boolean }
export interface PairingStores {
  requests: { create(r: NewPairingRequest): Promise<void>; find(id: string): Promise<PairingRequestRow | null>;
    spendAttempt(id: string): Promise<number>; settle(id: string, outcome: string, at: number): Promise<boolean>; pending(): Promise<PairingRequestRow[]>; prune(before: number): Promise<void>; stale(before: number): Promise<string[]> };
  devices: { get(id: string): Promise<DeviceRow | null>; upsert(d: DeviceUpsert): Promise<{ replaces: Replaces; previousSessionId: string | null } | null>; bySession(sessionId: string): Promise<DeviceRow | null>;
    list(accountId: string): Promise<DeviceRow[]>; rename(accountId: string, deviceId: string, name: string): Promise<boolean>;
    remove(i: { deviceId: string; accountId: string; sessionId?: string }): Promise<string | null> };   // metadata only; the credential is auth's session row
}
export interface Pairing<R extends string> {
  request(i: { deviceId: string; label: string; codeHash: string; rateKey: string; channel: PairingChannel }):
    Promise<Result<{ requestId: string; replaces: Replaces }, PairingRequestFailure>>;
  approve(s: ValidSession<R>, requestId: string, code: string, name: string): Promise<Result<{ deviceId: string; replaces: Replaces }, PairingFailure>>;
  decline(s: ValidSession<R>, requestId: string): Promise<void>;
  pending(accountId: string): Promise<{ requestId: string; label: string; replaces: Replaces; expiresAt: number }[]>;
  dropChannel(requestId: string): Promise<void>;
  ensureConfigured(i: { deviceId: string; accountId: string; name: string; token: Secret }): Promise<void>; // deploy-config token as device session
  device(s: ValidSession<R>): Promise<DeviceRow | null>; revokeDevice(s: ValidSession<R>, deviceId: string): Promise<boolean>;
  sweep(): PeriodicTask; close(): void;
}
/** Throws InvariantError if auth has no sessions.byMethod.device policy (a wiring bug). */
export function createPairing<R extends string>(auth: Auth<R>, o: { stores: PairingStores; limiter: RateLimiter; clock: Clock; random: Random;
  ttlMs?: number; maxAttempts?: number; maxParked?: number; labelMax?: number; nameRule?(n: string): string | undefined;
  notify?(p: { requestId: string; label: string }): Promise<void>; logger?: Logger }): Pairing<R>;
// ./device (node): newPairingCode(random, length?); normalizePairingCode(input); await hashPairingCode(code);
//                  DEVICE_RETRY: BackoffPolicy (1 to 30 min, full jitter) that the device's pairing loop runs under base retry
// ./pg: pgPairingStores(db, o?), pairingPgMigrations   ./stores/sqlite: sqlitePairingStores(db), pairingSqliteMigrations
// ./testing/pairing-stores memoryPairingStores()  ./testing/pairing-channel fakeChannel()  ./testing: pairingStoresContract, describe*Conformance
```
- **Depends on**: auth, env, lifecycle, base (RateLimiter, BackoffPolicy), result, log, pg-kit (`./pg` only), sqlite-kit (`./stores/sqlite` only), contract-kit (`./testing` only).
- **Adoption**: In mobile-code, migrate device ownership alongside auth sessions. Route approval to the process holding the channel and switch configured credentials to `ensureConfigured`. Verify restart, replacement and token invalidation before retiring the old registry. A restarted service can show an unexpired request, but the client must issue a new one to receive a token. Requests use auth’s revisioned records. Settlement reserves a request once, and the sweep removes settled rows after expiry.
- **Injected seams**: PairingStores; PairingChannel (WebSocket, SSE or long-poll); `notify` (normally push's Notifier, and never given the code); nameRule; auth's device SessionPolicy.
- **Conformance kit**: `pairingStoresContract` runs against memory, sqlite and pg. Behaviour tests check:
  - the code is stored only hashed, and a request burns after max attempts, while `invalid_name` spends no attempt;
  - a dropped channel settles the row, and `gone` leaves no session behind;
  - `owned_elsewhere` is returned for a foreign device id;
  - re-pairing revokes the previous session and reports `replaces`;
  - the device token validates with method `device` and survives a restart, and revokeDevice kills it;
  - notify never sees the code, and the parked count is capped.
- **Lineage**: mobile-code `server/src/pairing-service.ts`, `server/src/account/types.ts:58-67` DeviceRow, `docs/research/31-relay-account-model.md §3`. It keeps hash-only storage, five attempts, a per-IP window, a bounded label, distinct close reasons, settle-on-drop plus a sweep, persist-then-send, `replaces`, and the cooldown inside the device. It fixes the weld to the daemon envelope, the machine registry and a single account, and the separate device-token table (DAEMON_TOKENS now go through `ensureConfigured`).
- **Not included**: QR rendering and the approve card (app UI, which follows arm-then-confirm); the machine registry and session routing (product code).

### mail

- **What it is**: A mail sender port. A send returns an accepted value or a typed failure: `failed`, with a retryable flag, or `uncertain`. An uncertain send must never be repeated. The messageId is chosen and stored before the first byte goes out. The transports are a file outbox for dev and browser tests and SMTP through nodemailer. The env fragment selects exactly one transport through envOneOf.
- **Public surface**:
```ts
// . (neutral)
export interface MailAttachment { filename: string; contentType: string; content: Uint8Array }
export interface MailMessage { messageId: string; to: string; subject: string; text: string; html?: string;
  replyTo?: string; inReplyTo?: string; attachments?: readonly MailAttachment[] }
export const MailFailures: Failures<{ failed: { retryable: boolean }; uncertain: {} }> =
  defineFailures({ failed: z.object({ retryable: z.boolean() }), uncertain: z.object({}) });   // messages never carry keys or bodies
export type MailFailure = FailureOf<typeof MailFailures>;
export const TRANSPORT_KINDS = ["outbox", "smtp"] as const;
export interface MailSender { readonly kind: TransportKind; readonly from: string;
  send(m: MailMessage): Promise<Result<{ detail: string; providerId?: string }, MailFailure>> }
export function isMailAddress(v: string): boolean;
export function newMessageId(domain: string, random: Random): string;
export const MessageFailures: Failures<{ bad_recipient: {}; attachment_too_large: {}; empty_body: {}; bad_header: {} }> =
  defineFailures({ bad_recipient: z.object({}), attachment_too_large: z.object({}), empty_body: z.object({}), bad_header: z.object({}) });
export type MessageFailure = FailureOf<typeof MessageFailures>;
export function checkMessage(m: MailMessage, o?: { maxAttachmentBytes?: number }): Result<void, MessageFailure>;
export function checkEndpoint(mode: RuntimeMode, e: { host: string; tls: "implicit" | "starttls" | "plain"; allowSelfSigned?: boolean }):
  Result<void, EndpointRefused>;   // dev: loopback only; plain or self-signed only on loopback
export function mailEnv(prefix: string, o?: { required?: boolean }): EnvContract<MailEnvShape>;   // envOneOf over the two groups
// ./outbox (node): outboxSender({ file, from, clock })
// ./smtp (node, nodemailer): smtpSender({ host, port, tls, user, password: Secret, from, mode, allowSelfSigned? })
// ./node: senderFromEnv(values, { mode, clock, random, logger? }): MailSender | undefined
// ./testing/sender memorySender(script?)  ./testing: senderContract, describeSenderConformance(make, api)
```
- **Depends on**: base, result, env, http-guard, log, contract-kit (`./testing` only); nodemailer (`./smtp` only).
- **Adoption**: In nestfinder, replace the delivery config with `mailEnv`, persist the ID in the existing delivery row before dispatch and reconcile uncertain rows without retry. Compare file outbox messages before enabling SMTP. Keep inbound mail separate.
- **Injected seams**: Clock and Random; the outbox path. Message rendering belongs to the app.
- **Conformance kit**: `senderContract` runs each transport against a local fake: a loopback SMTP sink for SMTP. Classification tables give `failed` for a 4xx or 5xx, a connect failure or EAUTH, and `uncertain` when the final acknowledgement is lost after DATA. Failure messages never carry keys or bodies. checkEndpoint has its refusal table.
- **Lineage**:
  - Designed new: env selection reports conflicts. `send()` returns a Result, attachments are bytes, and env names come from the app.
  - nestfinder `apps/api/src/mail/transport.ts`, `delivery-config.ts`: keeps the accepted, failed and uncertain classification, messageId chosen first, isMailAddress, the loopback and TLS guard, and the password read from a file. Sending is split from IMAP.
- **Not included**: IMAP sync and bounce parsing (nestfinder product logic); HTML templates (brand code); a send queue (the app's job system retries under the uncertain rule).

### Local pairing notification

Use the pairing README's authenticated session and live request, the file README's open writer and the mail README's outbox sender. Start a runtime boss and pool as in jobs-postgres. Use a fresh queue with retries disabled. The job carries only the account, device identifier and durable message ID. The file log records the delivery outcome. Keep templates, recipient choice and authorization in the application.

```js
import { enqueueInTx, scopedWorker } from "@keel-kit/jobs-postgres";
import { newMessageId } from "@keel-kit/mail";
import { withSettings } from "@keel-kit/pg-kit";

export async function connect({ pairing, session, requestId, code, writer, sender, boss, pool, random }) {
  const tenant = session.accountId;
  const queue = "pairing_notice";
  await boss.createQueue(queue, { retryLimit: 0 });
  await scopedWorker(boss, pool, queue, {
    settingsFor: data => data.tenant === tenant ? { "app.tenant": tenant } : undefined,
  }, async ({ data }) => {
    const result = await sender.send({
      messageId: data.messageId, to: "to@example.com", subject: "Paired", text: "Device connected.",
    });
    const state = result.ok ? "accepted" : result.error.kind;
    await writer.write(tenant, [{
      op: "upsert", key: data.messageId, body: { type: "notice", state, deviceId: data.deviceId },
    }]);
  });
  const result = await pairing.approve(session, requestId, code, "Terminal");
  if (!result.ok) throw new Error(result.error.kind);
  const messageId = newMessageId("example.com", random);
  await withSettings(pool, { "app.tenant": tenant }, async tx => {
    const sent = await enqueueInTx(tx, boss, queue, { messageId, deviceId: result.value.deviceId }, {
      stamp: { setting: "app.tenant", field: "tenant" },
    });
    if (!sent.ok) throw new Error(sent.error.kind);
  });
  return messageId;
}
```

This single-account example registers one worker once. Stop the boss after it finishes, then close the pool, pairing service and writer. The pairing, job and file writes have separate commit points. A production app should persist a delivery claim before sending and reconcile interrupted or uncertain attempts by ID. Never retry an uncertain send.

## Vocabulary shared with other domains

**Defined here**
- **log**: `Logger`, `Fields`, `Level`, `noopLogger` and `RunWithContext`. Every keel package takes `logger?: Logger`.
  - `log/redact` provides `createRedactor`, `redactUrl`, `redactHeaders`, `CREDENTIAL_SHAPES` and `REDACTED`. drive, agent-claude-wire, browser (traces) and any `redact?(text)` seam call these.
  - `log/json` provides `createJsonLogger`; `log/context` provides `withLogContext` and `logContext`, which `log/pino` re-exports with `createLogger`.
  - `log/testing/logger` holds `memoryLogger`, the only Logger fake in keel.
- **env**: `RuntimeMode`, `Secret`, `EnvContract`, `InferEnv`, `envGroup`, `envOneOf`, `EnvProblems` (`EnvProblem`), `EnvFailures` (`EnvFailure`), `SecretManifest` and `secretManifestSchema`.
  - k3s-publish renders the `keel-env manifest` JSON into ExternalSecret YAML.
  - agent-stdio's child environment builder uses `Loaded.secretValues()` and the manifest names as its deny list.
- **http-guard**: `HttpFailures` (`HttpFailure`), `HTTP_STATUS`, `ErrorCatalog`, `defineErrorCatalog`, `httpErrorCatalog`, `REQUEST_ID_HEADER`, `TrustedProxies`, `clientAddress`, `rateKey`, the `rateLimit` middleware, the `HttpGuardEnv` context type of `./hono`, `OriginExpectation`, `LoopbackOriginAllowance`, `isLoopbackHost`, `isIpLiteral`, `readCappedText` and `readJson`.
  - push takes `isLoopbackHost` and `isIpLiteral`; log-stream takes `defineErrorCatalog`, `HTTP_STATUS` and `readJson`; pg-test and cli-pin take `isLoopbackHost` with `subdomains: false`.
  - `http-guard/node` provides `toRequest` and `writeResponse`. agent-sessions' dispatch handler and auth mount through them on node:http.
- **lifecycle**: `PeriodicTask` (its only definition), `Component`, `ComponentStatus`, `HealthReport` and `healthReportSchema`, `isReady`, `ShutdownPhase`, `ShutdownFailures` (`ShutdownFailure`), `ProcessSurface` and `Lifecycle.every`.
  - auth maintenance, the pairing sweep, the push digest flush, event-log pruneAll and the approval-gate sweep all register through `lifecycle.every`.
  - `lifecycle/build` provides `BuildInfo`, `BuildFailures` (`BuildUnknown`), `BUILD_META_NAME` and `buildMetaTag`. installable imports `BUILD_META_NAME` for its update sources and Vite plugin.
- **auth**: `AuthMethod`, `Carrier`, `SessionPolicy`, `ValidSession`, `AuthFailures` (`AuthFailure`), `LoginFailures` (`LoginFailure`), `AuthCrypto`, `CookieSpec`, `CookieScope`, `DevBypass`, `PgScope` and the store interfaces. Account ids are opaque strings, and roles and audiences are app strings.
  - The app's `authorize` for agent-sessions' `createDispatchHandler` wraps `auth.authenticate` and returns `DispatchAuthFailures` (owned by agent-sessions): `AuthFailures` `unauthenticated` and `ambiguous_auth` map to `unauthorized` (401), the name http-guard's `HttpFailures` gives 401, and `wrong_audience` and `no_access` map to `forbidden` (403).
  - log-stream's SSE and WebSocket endpoints authenticate at connect and re-check with `validate(token, { touch: false })`, closing on failure.
  - The server mints an agent's callback token with `capabilities.mint(parent, { audience })`.
- **auth-passkey**: `PasskeyStore`, `ChallengeStore`, `WebAuthnLib`, `EnrollFailures` (`EnrollFailure`) and `PasskeyRevokeFailures` (`PasskeyRevokeFailure`).
- **auth-pairing**: `PairingFailures` (`PairingFailure`), `PairingRequestFailures` (`PairingRequestFailure`), `PAIRING_CLOSE_REASONS`, `Replaces` and `DEVICE_RETRY`.
- **push**: `PushPayload<A>` (actions as `{ action: A; title: string }` objects), `pushPayloadSchema`, `PushSubscriptionInput`, `parseSubscription`, `SubscriptionFailures` (`SubscriptionFailure`), `presenceReportSchema`, `Presence` and `pushEnv`; `./server` `SendFailures` (`SendFailure`), `SendResult` and `URGENCIES`; and `./durable` `DurableFailures` (`DurableFailure`). installable depends on the push root only.
- **mail**: `MailSender`, `MailMessage`, `MailFailures` (`MailFailure`), `MessageFailures` (`MessageFailure`) and `TransportKind`.

**Imported**
- **base**: `Clock` (or `Pick<Clock,'now'>`), `every`, `Random`, `randomToken`, `IdSource`, `BackoffPolicy`, `backoffDelay`, `retry`, `RateLimiter`, `LimitRule`, `LimitTicket`, `RateLimiterFailures`, `memoryRateLimiter`, `sleep`, `withTimeout`, `FetchLike`, `Cancel`, `checkBackoffPolicy`, `systemClock`, `errorCode`, `decodeBase64url` (push's key checks) and `escapeAttribute` (lifecycle's meta tag). http-guard, auth and auth-pairing take the RateLimiter. The fakes come from `base/testing/*`, and `rateLimiterContract` from `base/testing`.
- **result**: `Result`, `ok`, `err`, `defineFailures`, `Failures`, `FailureOf` and `InvariantError`. `result/http` provides `ErrorBody` and `toErrorBody`, which are the only HTTP error envelope.
- **contract-kit**: `defineContract`, `runContract`, `vitestApi` and `nodeTestApi`.
- **pg-kit**: `Queryable`, `Migration`, and the `./migrate` runner that applies `authPgMigrations`, `passkeyPgMigrations` and `pairingPgMigrations` under its advisory lock.
- **sqlite-kit**: `openDatabase` (returning `Result<DatabaseSync, OpenFailure>`), `migrate` (returning `Result<{from, to}, MigrateFailure>`) and `SqliteMigration`.
- **file-store**: `writeFileAtomicSync`, `createFileAtomicSync` and `FileFailure`, for push's VAPID key file.
- **zod 4**: a peer dependency.

## Measurements before choices are final

- **Argon2id cost**: on the target cluster, time hash and verify at OWASP parameters with 1, 4 and 16 concurrent calls, in a pod with the intended memory limit. The target is 50 to 250 ms. The result sets `nodeAuthCrypto({ maxConcurrent })` and the pod limits.
- **Trusted proxy range**: in an app's pod behind the ingress proxy, log the socket peer and the raw X-Forwarded-For from a phone on mobile data and on wifi, over IPv4 and IPv6. This sets the CIDR list. Then confirm that a direct pod-IP request with a forged XFF is keyed on the peer. Not yet measured: http-guard ships no default list and trusts nothing, so no number in the package depends on it; the result goes into the app's configuration at the first deploy.
- **Request body cap**: `DEFAULT_BODY_LIMIT_BYTES` (1 MiB) is an estimate for JSON APIs, not measured. `REQUEST_ID_BYTES` (16) and the 128-character cap on an incoming request id are choices, and the embed preflight's 600 s max-age is carried over from the lineage.
- **Cookies on iOS**: confirm that a `__Host-` Secure Lax cookie survives a relaunch of the installed PWA on the production host. Check whether Safari keeps Secure cookies on `http://localhost`. If it does not, the loopback CookieScope drops Secure.
- **Magic-link handoff on iOS**: request a link from the installed PWA, open it in Safari, and confirm the PWA's poll receives the session. Measure the poll interval that keeps handover under about 2 s.
- **Passkeys**: enrol and log in with Face ID, both in Safari and in the installed PWA, with two accounts on one device. Discoverable selection must work, or login falls back to an identifier-first flow.
- **Drain timing**: measure the time from SIGTERM until the ingress proxy stops routing during a rollout. Set `drainDelayMs` above it and confirm zero 5xx responses. The manifest's `terminationGracePeriodSeconds` exceeds `drainDelayMs` plus `deadlineMs`. Not yet measured: it needs a rollout behind a real load balancer. Until then `drainDelayMs` 5 000, `deadlineMs` 10 000, `statusTimeoutMs` 2 000 and serve's `closeGraceMs` 5 000 are estimates. Measured in process (Node 26.9, a development machine; a child running createLifecycle, serve and installSignalHandlers on processSurface, with one periodic task and one idle keep-alive client, timed from the parent's kill to the child's exit event): SIGTERM to exit took a median 4.6 ms and at most 6.4 ms over 15 runs with drainDelayMs 0, all exiting 0; with a flush hook that never settles and deadlineMs 200, the child exited 1 every time, a median 205.9 ms and at most 209.4 ms over 10 runs.
- **Web Push to iOS installed PWAs**: record the endpoint hostnames returned, which confirms `DEFAULT_PUSH_SERVICE_SUFFIXES`. Also record delivery latency, foreground suppression, and the status after the app is removed (404 or 410 is expected). Not yet measured: it needs the installed app on a real iPhone, a deployed sender and a VAPID pair. Until then the suffix list comes from the browsers' documented endpoint hosts.
- **Web Push payload and endpoint limits**: `PUSH_PAYLOAD_MAX_BYTES` = 3993 is measured: with web-push 4.0.0's `encrypt` in aes128gcm and a fresh P-256 key, a binary search for the largest payload whose ciphertext fits 4096 bytes found an overhead of 103 bytes at every size (4096 bytes at 3993, 4097 at 3994). Generating a VAPID pair took about 0.04 ms (50 runs), so the real generator is cheap. `MAX_ENDPOINT_LENGTH` = 2048 is an estimate, not measured against real WNS endpoints. The 15 s send timeout, one-day TTL, 45 s presence window, 60 s lease, 24 h max age and 30 s to 5 min backoff are design values, not measured, and so is the cost of one TLS connection per send that `webPushLib` pays to abort a slow request.
- **node:sqlite on the session hot path**: run concurrent validate plus touch with WAL and busy_timeout, and check for SQLITE_BUSY and the p99. A failure moves touch to a batched write.
- **better-auth**: check its current source for token hashing at rest and an absolute session cap, to confirm or retract that reason in the decision below.

## Decisions

- **Auth is keel's own** (auth, auth-passkey, auth-pairing), wrapping @simplewebauthn and node:crypto. better-auth is not adopted: it owns its schema and migrations, which clashes with row-level security and plain SQL; it lacks the loopback link, a dev bypass that refuses to arm, pairing and revocable audience-bound capability tokens; and its release pace fights exact pins.
