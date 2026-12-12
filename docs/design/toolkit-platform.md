# Toolkit platform

This domain is keel's base layer and the tooling around it. It provides the conventions every package follows, the error model (`result`), the one conformance-kit form (`contract-kit`), the injected runtime primitives and their only fakes (`base`), and the one cross-process lock (`file-lock`). It also owns the checks that enforce these rules (`guards`, `toolkit-check`, `consumer-check`), the test and CI gates (`test-gate`, `ci-workflows`) and the deploy workflow (`k3s-publish`). Every rule is backed by a check that proves it cannot pass vacuously. Packages ship as compiled ESM, version independently and contain no brand names. A fake never drifts from the real implementation, because both run the same contract.

## Toolkit-wide conventions

**Layers.** Layers are a closed enum, declared in package.json `"keel": {layer, platforms, seams?, fixedGroup?}`. The order is `foundation < core < adapter < kit < surface`, and `tooling` sits beside them.
- **foundation** has no domain logic and depends only on foundation packages (result, contract-kit, base, log, cron).
- **core** is neutral domain logic and depends on foundation and core.
- **adapter** binds a platform, process, store or third-party service, and depends on foundation, core and adapter.
- **kit** is app-facing composition (app-shell).
- **surface** is React renderers and UI assemblies.
- **tooling** is test kits, checks, CLIs and workflows. It may depend on anything, but no runtime package may depend on tooling at runtime.

A package's layer is at least the highest layer that any of its subpaths imports, type-only imports included. The graph is acyclic. Tooling packages appear only as dev dependencies of runtime packages, used by unpublished test sources; no published subpath, `./testing` included, imports tooling. Dev edges count for acyclicity and waves, not for layering.

**Waves.** wave(dependency) ≤ wave(package) for every non-optional edge; `(optional, lazy)` edges are excluded from the wave rule but count for acyclicity. Packages in one wave build in dependency order.

**Platforms.** The platform (`neutral | node | browser | react-native`) is declared per subpath in `keel.platforms`. A foundation or core package has a neutral root. It may add thin platform subpaths (`./node`, `./pino`, `./hono`, `./react`) that import only third-party modules and foundation or core keel packages. A `./react` subpath that imports only react counts as neutral. Packages of layer adapter, kit, surface and tooling may mix platforms per subpath (for example a `./vite` node subpath inside a browser package); each subpath's imports match its declared platform. A neutral subpath that uses `AbortSignal` or `AbortController` compiles against lib `es2024` plus `dom`, because TypeScript 7 declares them only in the DOM lib; the neutral lint preset keeps every other DOM global out of the code. Inside one package, tsc cannot keep a neutral root free of Node types while Node subpaths share its build program, because `lib` and `types` apply per program. Until toolkit-check exists, the guard is the package's `.oxlintrc.json`: it extends `oxlint-neutral` and switches the platform rules off only for the Node subpath files and the tests (the layout is in dev-config's README).

**Errors.** Expected failures return `Result<T, E>`, where E is built by `defineFailures` and discriminated on `kind`. Each package declares its failures once, in the annotated form `export const XFailures: Failures<{ kindA: { field: T }; kindB: {} }> = defineFailures({ kindA: z.object({ field: z.T() }), kindB: z.object({}) })` with `export type XFailure = FailureOf<typeof XFailures>` (constant plural, type singular). Failure kinds are written in snake_case (`out_of_range`, `not_directory`), because a kind travels on the wire as `ErrorBody.error`. The annotation names each kind's payload type and is required under isolatedDeclarations; because `Failures` is invariant in its payload map, the compiler checks it against the schemas in both directions. A kind without payload is written `{}`. A package may declare several sets, one per API family. No package redeclares kinds another package owns, and no Result error position uses an inline `{ kind }` object. Code throws only `InvariantError`, and only for bugs. The one exception is contract-kit, which depends on nothing and so throws its own `ContractDefinitionError` for a malformed contract definition (a bug in the caller's test code). Fakes under `./testing` throw what the platform they stand in for throws (a `DOMException`, or fetch's `TypeError` for an unreachable host), so that callers' handling is tested against the real shapes. A status-tagged union is allowed only where the status is domain data: WriteOutcome (`landed | duplicate | scope_gone`), agent-contract Settled, pg-kit MigrateResult and approval-gate ApplyOutcome. result's README lists them. Every HTTP error body is `result/http` ErrorBody. The drive CLI's JSON envelope is the only other wire form.

**Seams.** Dependencies come in through a deps object. Time, randomness, ids, fetch and sockets come from `base`, and logging comes as `logger?: Logger` from `log` in every package that logs. result, contract-kit, base and cron log nothing and take no logger. Only a system implementation or a `./node` entry may read `Date.now`, `Math.random`, `setTimeout`, `fetch` or `process.env`. Fakes of base seams exist only in `base/testing/<seam>`, and other kits re-export them.

**Conformance kits.** Every seam contract is a contract-kit `Contract<S>`. contract-kit is an optional peer of every package whose `./testing` subpath imports it, never a regular dependency: an application that only runs the package does not install a test helper. A seam-owning package exports `<seam>Contract` and a thin `describe<Seam>Conformance(make, api)` from `./testing`, and puts its fakes in `./testing/<seam>`. A wrapper takes `(make, api, o?)` in that order. Composing owners' fakes into one instance is allowed and is not defining a fake. A suite that needs a browser, a device or a real engine may accept `vitestApi` only.

**Naming.** Package names are kebab-case and unique across keel, under one npm scope, `@keel-kit`, that is configured once in dev-config (`keel.json`); the workspace check fails on a package name outside it. The publisher is set once in `keel.json` (scope, author, repository); each package manifest repeats `author` and `repository`, and the workspace check holds them equal to it. No project, client, machine or person name may appear in a package name, in code, schemas, defaults or fixtures; guards' leak rule enforces this.

**Machine paths.** Machine paths come from `base/paths`. Each package writes only under `<root>/<package or CLI name>/`. Credentials, sessions, locks and leases go under state, never under cache. Directories are created 0700 and secret files 0600, written by temp file plus rename.

**Schemas and releases.**
- zod 4 is a peer dependency and validates every boundary: wire, file, env, recipe and CLI JSON.
- Packages ship compiled ESM with `.d.ts` and declaration maps, and version independently. `files` lists `dist` and `src`, so the maps resolve to the shipped source.
- result, base, log and zod are caret peers inside keel and exact pins in apps.
- The default engines floor is `>=22.18.0`. A package that needs a newer API raises its own floor: auth (argon2 in node:crypto), sqlite-kit, event-log-sqlite and one browser subpath (node:sqlite). guards follows its Babel 8 dependency: `^22.18.0 || >=24.11.0`.
- CI runs a test leg on each declared floor and on the development pin (Node 26.14.0, TypeScript 7.0.2, pnpm 11.28.2).
- Inside the keel workspace only, exports carry the `keel-source` condition pointing at `src/*.ts`, as the first key of every export entry: with `types` first, tsc reads a stale `dist`. The condition is switched on in two places for the workspace itself: each package's tsconfig files (`customConditions` in `tsconfig.json`, and in `tsconfig.build.json` once the package imports another keel package, because the build is type-checked before any `dist` exists) and the root `vitest.config.ts` (`ssr.resolve.conditions`, listed with Vite's defaults because the option replaces them, and inline projects with `extends: true`). A test that starts a package's source in a child process sets it there as well: `--conditions=keel-source` on the Node command line (consumer-check's bins, contract-kit's node:test runner), or `resolve.conditions` in a fixture Vitest config (contract-kit). The presets stay condition-free. pnpm replaces `exports` wholesale with `publishConfig.exports` when packing, so `publishConfig.exports` is a full copy of the map without the condition, and the workspace check asserts that it equals `exports` minus `keel-source`, subpath for subpath.

**Tests.** Tests live in `test/` and the file suffix selects the Vitest project: `*.test.ts`, `*.contract.test.ts` or `*.db.test.ts`. Fixed sleeps and wall-clock bounds are banned. There are no end-to-end suites.

**README.** Each README has the sections Purpose, Install, API, Seams, Testing and Lessons. Lessons records the rules learned in the source implementations, in neutral words.

## Packages

| package | layer | wave | purpose |
|---|---|---|---|
| dev-config | tooling | 1 | Shared tsconfig, oxlint (incl. the neutral-platform ban), Biome and Renovate presets, pnpm supply-chain template, and the single npm scope setting. |
| result | foundation | 1 | The error model: Result, defineFailures, wire failures, InvariantError, and `./http` ErrorBody as the only HTTP error envelope. |
| contract-kit | foundation | 1 | The one conformance-kit form: Contract<S> of named cases run by runContract under vitest or node:test. |
| base | foundation | 2 | Json, Clock, every, Random, IdSource, BackoffPolicy, retry, KeyedLane, Limiter, RateLimiter, sleep, withTimeout, the fetch and socket seams, `./pool`, `./paths`, and the only fakes. |
| guards | tooling | 2 | Whole-tree scanner engine with shrink-only ledgers, anti-vacuity plants, scanSources, built-in leak and timing rules, a dependency-free leak scan command, and `./snapshot` compareSnapshot. |
| consumer-check | tooling | 2 | The check any keel-consuming repository runs (exact pins, no local links, pnpm settings against dev-config's template, coherent Node and image pins, adoption file), plus the keel-link helpers. |
| toolkit-check | tooling | 3 | keel's own package checks: layers and per-subpath platforms, cycles, unique names, map dependencies and waves, ./testing shape, packed manifests, API diff, pins. |
| file-lock | adapter | 3 | The one cross-process lock: pid or progress liveness, the instanceId rule, label, token release, typed denials; it never throws. |
| ci-workflows | tooling | 4 | Reusable CI gates (node-gate with optional squawk, uv-gate), the Renovate workflow and keel's release workflow. |
| test-gate | tooling | 4 | Runs a full test gate under a per-repository machine lock, with idle-core worker sizing and private temp dirs; starts the command through proc's group spawn; lock under `<state>/test-gate/`. |
| k3s-publish | tooling | 7 | Reusable publish workflow for the k3s server: digest-pinned images, validated render including ExternalSecret and CNPG roles, OCI artifact, channel tag. Its home is the platform repository (infra/k3s). |

### dev-config

- **What it is**: These are the compiler, lint, format and update presets, plus the pnpm supply-chain template, that every keel package and consumer extends instead of keeping a near-copy. It also holds the one npm scope setting, which every keel tool reads. It contains files only, with no code.
- **Public surface**:
```jsonc
// exports (consumed via "extends" or read as JSON)
"./tsconfig/base.json"     // strict core: noUncheckedIndexedAccess, exactOptionalPropertyTypes,
                           // verbatimModuleSyntax, isolatedModules, erasableSyntaxOnly, noImplicitReturns
"./tsconfig/lib.json"      // nodenext, declaration + declarationMap, isolatedDeclarations,
                           // rewriteRelativeImportExtensions; no customConditions
"./tsconfig/node-app.json" // nodenext + allowImportingTsExtensions, noEmit (Node type stripping)
"./tsconfig/app.json"      // preserve + bundler, noEmit (Vite front ends)
"./tsconfig/neutral.json"  // lib ES2024+DOM (TypeScript 7 declares AbortSignal only in DOM), types: [];
                           // oxlint-neutral keeps DOM globals out of the code
"./oxlint.json"            // categories correctness=error, suspicious=warn; typeAware on with the promise rules,
                           // no-explicit-any, no-default-export (except *.config.ts), ^_ ignore patterns.
                           // oxlint's JSON extends takes a path, not a package specifier:
                           // "./node_modules/@keel-kit/dev-config/oxlint.json"
"./oxlint-neutral.json"    // + bans node:* imports and platform globals (the only no-platform-globals rule)
"./biome.json"             // formatter only: 2 spaces, lineWidth 100, double quotes, organizeImports;
                           // Markdown left as written; "root": false, extended by package specifier
"./renovate.json"          // preset for self-run Renovate: catalog, exact pins, SHA-pinned actions
"./pnpm-settings.yaml"     // engineStrict, saveExact, minimumReleaseAge 1440 with the keel scope excluded,
                           // trustPolicy no-downgrade, allowBuilds deny-by-default (boolean values, reason
                           // as a trailing comment). A template: pnpm has no include, so each workspace copies
                           // the block into pnpm-workspace.yaml and a check fails on drift
"./keel.json"              // { "scope": "@keel-kit", "author", "repository" }: the publisher, set once
```
- **Depends on**: peers `typescript` 7.0.x for the tsconfig presets, and `oxlint`, `oxlint-tsgolint` and `@biomejs/biome` as optional peers for the lint and format presets, with caret ranges from keel's `peers` catalog. Type-aware lint does not use the installed `typescript`: `oxlint-tsgolint` bundles its own compiler. **Injected seams**: none. Consumers add DOM lib, jsx and paths locally, and the presets never name a project path or an export condition. **Conformance kit**: `test/presets.test.ts` compiles and lints fixtures and checks three outcomes: an enum fails under erasableSyntaxOnly; an extensionless relative import fails under node-app.json but passes under app.json; and `node:fs` or `document` fails under oxlint-neutral. A fourth fixture proves type-aware lint is on: a floating promise across a `keel-source` import must be reported, because without type information the rule passes silently. The comparison of a workspace with the template, and the rule that an `allowBuilds` entry carries a boolean and a reason, are owned by consumer-check; its test holds keel's own `pnpm-workspace.yaml` to the template.
- **Lineage**:
  - nestfinder `tsconfig.base.json`: keeps the strict core. It is split into lib, node-app and app presets, gains erasableSyntaxOnly, and drops customConditions.
  - The platform repository's server launchers: their nodenext type-stripping setup becomes node-app.json.
  - leeway `.oxlintrc.json`, `biome.json`, `pnpm-workspace.yaml`: keeps category-driven oxlint, Biome as formatter only, and the release-age, trustPolicy and allowBuilds settings. Its caret dev ranges become catalog pins.
  - mobile-code `.oxlintrc.json` (513 lines): keeps the `^_` patterns and preserve-caught-error. The hand-expanded rule list becomes categories, and project bans stay in project override files.
  - noImplicitReturns is on. Unused-variable checks move to oxlint.
- **Not included**:
  - An ESLint preset: oxlint covers the rules. ui-guard ships its own ESLint rule objects.
  - A Prettier preset: Biome is the formatter.
  - An `.npmrc` template: consumer-check reads npm files, and npm repositories move to pnpm.
- **Adoption note**: the platform repository's TypeScript guidance that internal packages export TypeScript source is edited in the same change that lands dev-config. It becomes: published packages export compiled JS, and their source condition exists only inside the publishing workspace.

### result

- **What it is**: result is the error model for every keel package. Failure kinds carry typed payloads, are declared once per package, and serialize without their cause. `./http` is the only HTTP error envelope, and `./invariant` carries the error for bugs without zod. The README lists the four permitted status unions (WriteOutcome, Settled, MigrateResult, ApplyOutcome) and the declaration convention above.
- **Public surface**:
```ts
export interface FailureBase<K extends string = string> { readonly kind: K; readonly message: string; readonly cause?: unknown }
export interface Ok<T> { readonly ok: true; readonly value: T }
export interface Err<E> { readonly ok: false; readonly error: E }
export type Result<T, E extends FailureBase> = Ok<T> | Err<E>;          // no default E
export function ok<T>(value: T): Ok<T>; export function ok(): Ok<void>;
export function err<E extends FailureBase>(error: E): Err<E>;

export type ReservedKey = "kind" | "message" | "cause";             // a payload may not use these keys
export type PayloadMap = { readonly [kind: string]: object };          // kind -> payload type beyond kind/message/cause
export type FailureDefs = Readonly<Record<string, z.ZodObject>>;      // kind -> payload schema; the argument of defineFailures
export type PayloadsOf<D extends FailureDefs> = /* kind -> z.output of its schema; z.object({}) maps to {} */;
export type FailureIn<P extends PayloadMap, K extends keyof P & string> = /* { kind: K; message; cause? } & P[K] */;
export type WireFailure<P extends PayloadMap> = /* union over kinds of { kind; message } & P[kind]; no cause */;
export type MakeArgs<T> = {} extends T ? [data?: T, cause?: unknown] : [data: T, cause?: unknown];
export interface Failures<in out P extends PayloadMap> {               // invariant: the annotation is checked against the schemas
  readonly kinds: readonly (keyof P & string)[];
  readonly schema: z.ZodType<WireFailure<P>>;                          // strict; has no cause field (toWire omits it)
  make<K extends keyof P & string>(kind: K, message: string, ...rest: MakeArgs<P[K]>): FailureIn<P, K>;  // data optional when empty or all optional; cause last
  is(value: unknown): value is FailureIn<P, keyof P & string>;          // shape check, never instanceof
  toWire(f: FailureIn<P, keyof P & string>): WireFailure<P>;
}
type NoReservedKeys<D> = /* unknown, or a required property naming the reserved keys D's schemas use */;  // not exported
/** A reserved payload key is a compile error at the call; at run time it, or a set without kinds, throws InvariantError. */
export function defineFailures<const D extends FailureDefs>(defs: D & NoReservedKeys<D>): Failures<PayloadsOf<D>>;
export type FailureOf<F> = F extends Failures<infer P> ? FailureIn<P, keyof P & string> : never;  // no constraint
export function resultSchema<T extends z.ZodType, E extends z.ZodType>(value: T, error: E): z.ZodType<Ok<z.output<T>> | Err<z.output<E>>>;  // strict
/** Rethrows an InvariantError (a bug); a throwing toFailure rejects. */
export function attempt<T, E extends FailureBase>(fn: () => Promise<T>, toFailure: (thrown: unknown) => E): Promise<Result<T, E>>;

export class InvariantError extends Error {
  override readonly name: "InvariantError";
  constructor(message: string, options?: { readonly cause?: unknown });
}
export function isInvariantError(e: unknown): e is InvariantError;      // brand Symbol.for("result.InvariantError")
export function invariant(condition: unknown, message: string): asserts condition;
export function assertNever(value: never, context?: string): never;
// ./invariant (neutral, imports nothing): InvariantError, isInvariantError, invariant and assertNever again,
// for code that must not load zod (tokens ./color, icons ./lucide).

// ./http (neutral)
export interface ErrorBody { readonly error: string /* failure kind */; readonly message?: string; readonly requestId?: string;
                             readonly retryAfterSeconds?: number; readonly field?: string }
export const ErrorBody: z.ZodType<ErrorBody>;                          // retryAfterSeconds a whole number >= 0; unknown keys stripped
export interface ErrorBodyOptions { readonly requestId?: string }
/** kind -> error, message kept; retryAfterSeconds (a finite number, rounded up to whole seconds) and field (a string)
 *  are lifted from the payload when present with that type; requestId comes from the options; no other payload
 *  field and never the cause. */
export function toErrorBody(failure: FailureBase, o?: ErrorBodyOptions): ErrorBody;
```
- **Payload rules**: a payload is a `z.object`; optional fields are exact-optional (`.exactOptional()`, so they match `exactOptionalPropertyTypes`); a payload may not use the keys `kind`, `message` or `cause`. Annotations match the schema output exactly, so an array field is written `T[]`, not `readonly T[]`.
- **Depends on**: peer `zod ^4`. **Injected seams**: none; it is pure. **Conformance kit**: none, because it declares no seam, so it has no `./testing` subpath. The tests check four things: a cause never appears in toWire, schema output or toErrorBody; a payload survives a round trip; a recorded wire Result and ErrorBody from every earlier release still parse (the record taken before the first release is `test/fixtures/wire/initial.json`, each release adds `<version>.json`, and the test fails when the folder is empty); and isInvariantError recognises an error from a second copy of the module, loaded twice in one test, where `instanceof` fails. Only the failure wire schema and resultSchema are strict; the ErrorBody schema strips unknown keys.
- **Lineage**:
  - leeway's failure model: keeps the kind-discriminated union with per-kind fields validated by zod. It becomes the generic defineFailures.
  - mobile-code (335 ad hoc `ok:false` sites, for example `daemon/src/bridge/git.ts:385` and `shared/src/bridge-events.ts:673`): keeps failures as values. String error fields become closed kinds.
  - Ad hoc result shapes in the domain designs, the lock `{acquired}` shapes and drive's DriveErrorCode all migrate to defineFailures in their owning packages.
  - http-guard's ErrorBody and ErrorCatalog are re-expressed on `./http`, so catalog codes are failure kinds.
- **Not included**:
  - map, flatMap and pipe combinators: no repository chains results.
  - A retryable flag: retry belongs to the caller, as a kind carrying `retryAfterSeconds`.
  - The HTTP status mapping: http-guard owns it.

### contract-kit

- **What it is**: This is the single form of every conformance kit. A contract is a list of named cases that run against any implementation, real or fake, under the runner the caller passes in, using that runner's own deep equality.
- **Public surface**:
```ts
export interface CaseContext {
  readonly signal: AbortSignal;                              // aborted on the runner's timeout, and always once the case has ended
  onCleanup(fn: () => void | Promise<void>): void;           // reverse order, awaited, also when the case throws;
                                                             // a failing cleanup fails the case
  equal(actual: unknown, expected: unknown, label?: string): void;
}
export interface ContractCase<S> { readonly name: string; run(subject: S, ctx: CaseContext): void | Promise<void> }
export interface Contract<S> { readonly name: string; readonly cases: readonly ContractCase<S>[] }
export function defineContract<S>(name: string, cases: readonly ContractCase<S>[]): Contract<S>;

export interface TestApi {
  readonly runner: "vitest" | "node-test";
  describe(name: string, fn: () => void): unknown;
  it(name: string, fn: (signal: AbortSignal) => Promise<void>, timeoutMs?: number): unknown;  // the runner's signal, aborted on its timeout
  skip(name: string, reason: string): unknown;                       // reported as skipped, with its reason
  equal(actual: unknown, expected: unknown, label?: string): void;
}
/** Thrown by defineContract and runContract for a malformed definition: a blank contract name, a blank or duplicate
 *  case name, a skip of an unknown case, a skip with a blank reason. Thrown while the suite is collected, so the
 *  test file fails. */
export class ContractDefinitionError extends Error { override readonly name: "ContractDefinitionError" }
export type VitestApi = TestApi & { readonly runner: "vitest" };   // for browser, device and real-engine suites
export interface Skip { readonly case: string; readonly reason: string }
export interface RunOptions { readonly label?: string; readonly skip?: readonly Skip[]; readonly timeoutMs?: number }
/** One suite, one test per case. make runs once per case that runs, never for a skipped case.
 *  An unknown skip name fails; every skip needs a reason. */
export function runContract<S>(contract: Contract<S>, make: () => S | Promise<S>, api: TestApi, options?: RunOptions): void;

// ./vitest     export const vitestApi: VitestApi;     (optional peer: vitest)
// ./node-test  export const nodeTestApi: TestApi & { readonly runner: "node-test" };   (node:test + node:assert)
// Under Vitest a skip is reported as "<name> [skipped: <reason>]", because Vitest's skip takes no reason.
// The wrapper every seam owner exports from ./testing, always (make, api, o?) in that order:
//   export const describeXConformance = (make, api, o?) => runContract(xContract, make, api, o);
```
- **Depends on**: nothing, with `vitest` as an optional peer for `./vitest`. Because it does not depend on result, a definition error throws the local `ContractDefinitionError` instead of `InvariantError`, the one exception recorded in the errors convention. **Injected seams**: TestApi. **Conformance kit**: none, because it is the form itself, so it has no `./testing` subpath. Its tests run one sample contract through both bindings, in separate `vitest run` and `node --test` processes, and check a pass with a skip, a failing `equal` with its label, a timeout that aborts the case signal, an unknown skip and a blank reason. Nothing in the root entry or in `./node-test` imports Vitest, so a project that uses only `node:test` loads both without it.
- **Lineage**:
  - mobile-code `docs/research/21-fake-claude-test-double.md` and the `daemon/test/fixtures` faithfulness guard: keeps the rule that a fake meets the same contract as the real thing. This one-off becomes the reusable form.
- **Not included**:
  - An assertion library: each runner's equality is injected.
  - Property-based generation: no repository uses it.

### base

- **What it is**: base holds the injected primitives every package takes instead of reaching for globals: time, randomness, ids, backoff and retry, per-key ordering, concurrency limits, rate limits, timeouts, the fetch and socket seams, a warm-resource pool and machine paths. It contains the system implementations and the only fakes of these seams. A consumer that needs only time takes `Pick<Clock, "now">`. base logs nothing, so it takes no logger. Its root also carries systemIds (so no caller builds its own IdSource from crypto) and every's `onError` (so a rejected tick has somewhere to go).
- **Public surface**:
```ts
export type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
export type JsonObject = { [k: string]: Json };  export type Cancel = () => void;
/** setTimeout calls fn once, never synchronously and never before ms; negative or NaN counts as 0, Infinity never fires. */
export interface Clock { now(): number /* epoch ms */; setTimeout(fn: () => void, ms: number): Cancel }
/** A delay past the platform timer limit (2^31 - 1 ms) is waited out in steps, so it never fires early. */
export function systemClock(o?: { unref?: boolean }): Clock;
/** Single-flight: a tick still running when the next is due is skipped, never stacked. A rejection goes to onError (default: rethrown asynchronously). */
export function every(clock: Clock, ms: number, fn: () => void | Promise<void>,
  o?: { signal?: AbortSignal; immediate?: boolean; onError?: (e: unknown) => void }): Cancel;
export interface Random { bytes(n: number): Uint8Array }
export const systemRandom: Random;
export function randomToken(random: Random, bytes?: number /* 32 */): string;    // base64url
export function randomInt(random: Random, maxExclusive: number): number;
export interface IdSource { next(): string }
export const systemIds: IdSource;                                                // UUID v4 from systemRandom
export interface BackoffPolicy { baseMs: number; maxMs: number /* below 2^48 */; factor?: number /* 2 */;
  jitter: "full" | "equal" | "none"; maxAttempts?: number }
/** Delay before retry `attempt` (1-based): min(maxMs, baseMs * factor^(attempt-1)), jittered, 0 for baseMs 0 at any attempt.
 *  maxAttempts counts every call, the first included: maxAttempts 4 allows four calls, so null from retry 4 on (attempt >= maxAttempts).
 *  maxAttempts is a whole number >= 1; a policy that allows no call is an InvariantError. Absent: no limit. */
export function backoffDelay(p: BackoffPolicy, attempt: number /* 1-based retry */, random: Random): number | null;
/** false gives up with the failure; true waits the policy's delay; { delayMs } waits that instead (not capped by maxMs) and still counts toward maxAttempts. */
export type RetryDecision = boolean | { delayMs: number };
/** Runs call until ok, a false decision or maxAttempts calls, sleeping on the clock between calls; returns the last result.
 *  `aborted` before the first call or during a wait; a throw is a bug and propagates, and a malformed policy throws before the first call. Default hook: retry every failure. */
export function retry<T, E extends FailureBase>(call: (attempt: number /* 1-based call */) => Promise<Result<T, E>>,
  o: { policy: BackoffPolicy; clock: Clock; random: Random; signal?: AbortSignal; shouldRetry?(failure: E, attempt: number): RetryDecision }):
  Promise<Result<T, E | AbortedFailure>>;
/** Per-key strict order; a failure never wedges the lane; idle keys are dropped. */
export interface KeyedLane { run<T>(key: string, fn: () => Promise<T>): Promise<T>; idle(key: string): Promise<void>; readonly size: number }
export function createKeyedLane(): KeyedLane;
export const LimiterFailures: Failures<{ busy: {queued: number}; aborted: {} }>;
export type LimiterFailure = FailureOf<typeof LimiterFailures>;
export interface Limiter { run<T>(fn: (signal: AbortSignal) => Promise<T>, signal?: AbortSignal): Promise<Result<T, LimiterFailure>>;
  readonly running: number; readonly queued: number }                            // FIFO; abort frees the place
export function createLimiter(o: { concurrency: number; maxQueue?: number }): Limiter;
/** RateLimiter: how much starts per time window. Limiter: how much runs at once. Different questions, kept apart. */
export interface LimitRule { name: string; key: string; limit: number /* whole, >= 1 */; windowMs: number /* > 0 */ }
export const RateLimiterFailures: Failures<{ rate_limited: { rule: string; retryAfterMs: number } }>;
export type RateLimiterFailure = FailureOf<typeof RateLimiterFailures>;
export interface LimitTicket { id: string; rules: readonly LimitRule[] }
export interface RateLimiter {   // atomic within one call: a slot in every rule or none
  take(rules: readonly LimitRule[]): Promise<Result<LimitTicket, RateLimiterFailure>>;   // the refusing rule with the longest wait
  refund(ticket: LimitTicket): Promise<void>;                                             // exactly the ticket's slots, once
}
export const WHEN_FULL = ["deny", "evict-oldest"] as const;  export type WhenFull = (typeof WHEN_FULL)[number];
export function memoryRateLimiter(o: { maxKeys: number; whenFull: WhenFull; clock: Pick<Clock, "now"> }): RateLimiter; // single-process, sliding windows
/** For outbound callers: on rate_limited sleeps retryAfterMs on the clock and takes again; rate_limited at once when the slot lies past maxWaitMs. */
export function waitForSlot(limiter: RateLimiter, rules: readonly LimitRule[], o: { clock: Clock; signal?: AbortSignal; maxWaitMs?: number }):
  Promise<Result<LimitTicket, RateLimiterFailure | AbortedFailure>>;
export const TimeoutFailures: Failures<{ timeout: {ms: number}; aborted: {} }>;
export type TimeoutFailure = FailureOf<typeof TimeoutFailures>;
export type AbortedFailure = Extract<TimeoutFailure, { kind: "aborted" }>;   // sleep's, retry's and waitForSlot's
export function sleep(ms: number, o: { clock: Clock; signal?: AbortSignal }): Promise<Result<void, AbortedFailure>>;
/** The work is left to settle; only the wait ends. */
export function withTimeout<T>(p: Promise<T>, ms: number, o: { clock: Clock; signal?: AbortSignal }): Promise<Result<T, TimeoutFailure>>;
export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
export const WS_STATE: { connecting: 0; open: 1; closing: 2; closed: 3 };
export interface WebSocketLike { url; readyState: number; send(data: string | ArrayBuffer | Uint8Array<ArrayBuffer>): void;
  close(code?, reason?): void; add/removeEventListener<K extends "open" | "message" | "error" | "close">(type: K, listener) }
  // listeners read SocketMessageEvent { data } and SocketCloseEvent { code; reason; wasClean }; the platform WebSocket satisfies it
export type WebSocketFactory = (url: string, protocols?: string | readonly string[]) => WebSocketLike;
/** The platform WebSocket; a connection that fails before it opens (refused, unresolvable, rejected handshake)
 *  reports error with readyState CLOSED, then one close with 1006 and wasClean false. A connection dropped after
 *  it opened may close without a preceding error on Node 22. */
export const systemWebSocket: WebSocketFactory;
export interface EventSourceLike { url; readyState: number /* 0|1|2 */; close(): void;
  add/removeEventListener(type: string, listener: (e: SourceMessageEvent /* { data; lastEventId } */) => void) }
export type EventSourceFactory = (url: string, init?: { withCredentials?: boolean }) => EventSourceLike;
// ./pool        class ResourcePool<R extends {close(): Promise<void>}>({clock: Pick<Clock, "now">, idleMs}): use({key, group, mint, isStale?, keepOnError?}, body),
//               exclusive(group, body), closeIdle(), closeGroup(g), closeAll(), warmKeys. Starts no timers; keys never exposed in errors.
//               Groups are serialized on a KeyedLane; a key belongs to one group, and using it under another is an InvariantError.
//               A failed close is swallowed (base logs nothing). closeAll lets calls already made run, then closes them; use or
//               exclusive called after closeAll is an InvariantError.
// ./paths (node) keelPaths(env: Record<string, string | undefined>, o: { home: string }): { config; state; cache }
//               export type KeelPaths = ReturnType<typeof keelPaths>
//               ownDir(root: string, name: string): string; ensurePrivateDir(path: string): Result<string, PathFailure>  // 0700
//               PathFailures: Failures<{ not_directory: {path: string}; unusable: {path: string; errno: PathErrno} }>
//               PATH_ERRNOS = ["EACCES", "EPERM", "EROFS", "ENOSPC", "ENOTDIR", "EIO", "other"]; empty or relative env values are ignored
//               export type PathFailure = FailureOf<typeof PathFailures>
// ./testing     clockContract, randomContract, idsContract, fetchContract, webSocketContract, eventSourceContract, rateLimiterContract + describe<Seam>Conformance
//               Subjects: ClockSubject {clock, pass(ms)}; FetchSubject {fetch, origin, route(method, path, handler), unreachable};
//               WebSocketSubject {connect, url, refusedUrl, next(): Promise<WebSocketPeer>}; EventSourceSubject {connect, url, next(): Promise<EventSourcePeer>};
//               RateLimiterSubject {create(full?: {maxKeys, whenFull}): RateLimiter, pass(ms)}
// ./testing/clock        fakeClock({now?}): Clock & { advance(ms): Promise<void> /* drains microtasks */; set(ms): void; pending(): number }
//                        advance fires due timers in order with now() at each due time; it drains by yielding one platform macrotask,
//                        a MessageChannel message rather than a timer, so a fired timer costs microseconds, not a timer's 1 ms clamp;
//                        overlapping advances run one after the other; advance(Infinity) is an InvariantError;
//                        set jumps now(): a timer it made overdue fires once on the next advance, so every() resumes its cadence from the jump
// ./testing/random seededRandom(seed)   ./testing/ids sequentialIds(prefix?)   ./testing/fetch fakeFetch({onUnhandled?: "throw"|"network-error"})
//                        fakeFetch(): { fetch; on(method, match: path | URL | RegExp | test, handler); requests }; "throw" rejects with InvariantError
//                        a URL match is a URL or a full URL string, compared by href; on() refuses any other string with an InvariantError
//                        as the platform: response.url is the request URL without its fragment; an abort after the response errors the body
// ./testing/event-source eventSourceHub({autoOpen?})   ./testing/web-socket webSocketHub()   (per-instance state, never static)
//                        hubs: { connect; sockets | sources; last; next() }; server-side helpers (open, message | emit, serverClose, fail)
//                        deliver asynchronously, as the platform does, and resolve once the listeners have run
```
- **Machine paths**: `keelPaths` resolves each root in order:
  - config: `$KEEL_CONFIG_HOME`, then `$XDG_CONFIG_HOME/keel`, then `~/.config/keel`;
  - state: `$KEEL_STATE_HOME`, then `$XDG_STATE_HOME/keel`, then `~/.local/state/keel`;
  - cache: `$KEEL_CACHE_HOME`, then `$XDG_CACHE_HOME/keel`, then `~/.cache/keel`.

  Defaults always come from keelPaths. An explicit directory a caller supplies (for example an image build's cache directory) may lie outside the keel roots.
- **Retry and rate limits**:
  - `maxAttempts` counts every call, the first included, so a policy says how many calls a caller makes. The smallest legal value is 1, one call and no retry; 0 would allow no call and is a bug.
  - `retry` owns the loop: the wait, the attempt count, the abort. Classification stays with the caller, through `shouldRetry`, because only the caller knows which of its failures are worth another call. The call returns a `Result`, as every expected failure in keel does; a throw is a bug and is never retried.
  - A delay the hook gives replaces the policy's delay for that wait and is not capped by `maxMs`: a server's Retry-After is the earliest a new call can succeed, and waiting less only earns another refusal. A hook that finds the delay too long returns false. Each such retry still counts toward `maxAttempts`.
  - An abort before the first call or during a wait returns sleep's `aborted`; an abort during a call is the call's own, since base cannot know what the call does with it.
  - base owns the one RateLimiter, for outbound calls and for http-guard's inbound rules alike. RateLimiter (how much per time window) and Limiter (how much at once) answer different questions and stay separate types.
  - `memoryRateLimiter` keeps a sliding window per rule name and key: a slot frees exactly windowMs after it was taken, so `now + retryAfterMs` never moves later while nothing else is taken. A take that more than one rule refuses reports the rule with the longest wait, the earliest moment every refusing rule can have a slot. A ticket refunds only its own slots, once. At most `maxKeys` rule and key pairs are tracked; when all are in use, `deny` refuses a take that needs a new one until a pair empties, and `evict-oldest` forgets the pair taken from least recently. A take that names one rule and key twice, or more rules than maxKeys, is a bug.
  - `waitForSlot` measures its `maxWaitMs` from its start on the clock and gives up at once, with the last `rate_limited`, when the next slot lies beyond it.
- **Depends on**: result (caret peer), zod (peer, for the failure sets), plus contract-kit for `./testing` only (optional peer). **Injected seams**: base defines them all (clock, random, ids, fetch, event-source, web-socket, rate-limiter), and `keel.seams` lists exactly these. The rate limiter has no separate fake: `memoryRateLimiter` on the fake clock is its test double. **Conformance kit**: `test/*.contract.test.ts` runs every contract against both the system implementation and the fake. That covers systemWebSocket and Node's fetch and EventSource against a local server, on Node 22.18 and 26. Node 22 fires `error` for a refused WebSocket connection and never fires `close`, so systemWebSocket reports readyState CLOSED from the error on, discards send and close there, dispatches close 1006 one macrotask after an error the platform leaves unclosed, drops a late native close, and passes a platform that closes on its own through unchanged. Node's fetch and EventSource meet their contracts as they are on both versions, so their system implementation is the platform's own. Node 22.18 and 26 have EventSource only behind `--experimental-eventsource`, so the root Vitest config passes that flag to the contract project; the real EventSource run is never skipped, and a runtime without it fails the file. The fakes must show the same readyState transitions and event order as the real implementations. `rateLimiterContract` runs against `memoryRateLimiter` and any shared implementation. It covers an atomic multi-rule take, an exact refund, keys and rule names counted apart, a concurrent burst where N parallel takes against limit L give exactly L, a monotonic retryAfter with a take succeeding once it has passed, and deny-when-full versus evict; an implementation without a key cap skips the two full cases with a reason. Table tests check:
  - backoff caps, each jitter mode at seeded values, `null` once maxAttempts calls are made, and maxAttempts 0 refused;
  - retry's call times on the fake clock, a hook delay beyond maxMs, a hook stop, one call at maxAttempts 1, and `aborted` during a wait;
  - waitForSlot waiting retryAfterMs, its maxWaitMs bound and abort;
  - that `every` skips a slow tick;
  - that a rejected lane run leaves the next one unaffected;
  - that the limiter never exceeds concurrency and returns `busy` beyond maxQueue;
  - the pool cases;
  - the `keelPaths` precedence;
  - that systemWebSocket, over a platform socket that never closes after an error, reports CLOSED and discards send and close from the error on, closes once with 1006, forwards a late native close at most once, and reaches close listeners added before and after the error.
- **Lineage**:
  - mobile-code `server/src/transcripts/write-lane.ts`: keeps the chain on a settled tail and drops the key when done. A private class becomes KeyedLane.
  - mobile-code `#now` fields (`daemon/src/servers/*`) and the three inline FakeWebSocket classes (`web/test/runtime/client-transport.test.ts`, `daemon/test/server-connection.test.ts`, `daemon/test/pairing/pair.test.ts`): one Clock and one contract-checked webSocketHub replace them.
  - mobile-code's pairing cooldown and device retry: these use retry and backoffDelay.
  - mobile-code `server/src/account/rate-limit.ts`: keeps the fail-closed key cap and reserve-then-refund. The single-key synchronous limiter becomes an atomic multi-rule RateLimiter in base, so outbound callers and http-guard share one.
  - Designed new: retry, because hand-rolled retry loops miscounted their calls by one; the loop is base's and the classification the caller's.
  - nestfinder `apps/api/src/routes/events.ts` withTimeout and `apps/worker/src/service.ts`: keeps a timeout that leaves the work running and a scheduler that never overlaps. Both become withTimeout and every.
  - nestfinder `apps/web/src/testing/fake-event-source.ts`: keeps `open`/`fail(fatal)`/`emit`. Static instances no longer leak between tests.
  - timetracking `src/app/agent/session.ts` enqueue: this per-thread chain is KeyedLane.
  - The mobile-code embedder: its concurrency gate becomes createLimiter with an abortable, bounded queue.
  - drive's ad hoc cache root: it becomes `./paths`, with locks and sessions moved to state.
  - `./pool` is designed new, for browser's sharedBrowser: one warm resource per group, driven by the caller's cadence.
- **Not included**:
  - HTTP failure classification: llm-client and other callers classify their own failures and parse Retry-After, and hand both to retry through `shouldRetry`.
  - Filesystem and spawn seams: their owners are file-store and proc.
  - Structured concurrency or an Effect runtime.
  - Time-ordered ids: no need has been seen.
  - Logging: log is a separate foundation package, and base itself logs nothing.

### guards

- **What it is**: guards is the one source-scanning engine. It has shrink-only ledgers, a closed reason set per rule, and anti-vacuity checks (a minimum file count and a planted offender per rule). It also scans in-memory files for editor and agent hooks. Built-in rules cover NUL bytes, brand and vocabulary leaks, fixed sleeps and wall-clock bounds, ambient seam reads, and canonical-owner re-derivations. ambientRule is the mechanism behind the conventions' ban on ambient reads. `./snapshot` is the snapshot gate that CI never updates. ui-guard is a rule pack on this engine.
- **Public surface**:
```ts
export interface SourceFile { readonly path: string; readonly text: string }        // repo-relative, '/'
export interface Hit { readonly line: number; readonly snippet: string;
  readonly withholdPath?: boolean;        // the path itself matched a leak term: the file's findings show path#N
  readonly withholdLine?: boolean }       // the line matched a leak term: other rules' findings on it show "(line withheld)"
export interface Finding extends Hit { readonly rule: string; readonly path: string }
export interface Rule { readonly id: string; readonly extensions: readonly string[];  // "*" = every text file
  readonly reasons?: readonly string[]; readonly hint?: string;                     // no reasons = no ledger allowed
  readonly paths?: readonly string[];       // globs over repo-relative paths; when given, the rule reads only those
                                            // (and its plant must match them)
  scan(file: SourceFile): readonly Hit[];
  scanBinary?(path: string, bytes: Uint8Array): readonly Hit[] }                   // raw bytes of binary files
export interface LedgerRow { readonly path: string; readonly rule: string; readonly count: number;
  readonly reason: string; readonly issue?: string; readonly due?: string }        // shrink-only
export interface GuardConfig { root: string;   // absolute for runGuard; the bin resolves a relative root against the config's folder
  include: readonly string[]; exclude?: readonly string[];
  files: "git" | "glob"; rules: readonly Rule[] /* nulByteRule always added */; ledger?: readonly LedgerRow[];
  minFiles: number; plants: Readonly<Record<string, SourceFile>>; binaryExtensions?: readonly string[];
  today?: string }   // YYYY-MM-DD; when given, a ledger row past its `due` is a violation (the bin passes the system date);
                     // a `due` or `today` that is not a calendar date written YYYY-MM-DD is itself a violation
export interface GuardReport { scanned: number; findings: readonly Finding[]; violations: readonly string[];
  transient: boolean }   // transient: the scan itself failed (parse or read); block, never store as a verdict
export function runGuard(config: GuardConfig): GuardReport;
export function scanSources(o: { files: ReadonlyMap<string, string>; rules: readonly Rule[];
  ledger?: readonly LedgerRow[]; changed?: readonly string[]; today?: string }): GuardReport;
export function blankComments(text: string, extension: string, path?: string): string;  // keeps line numbers; a parse
                                                                                       // failure names `path`
export const GuardFailures: Failures<{ parse: {path: string; line: number}; unreadable: {path: string} }>;
export type GuardFailure = FailureOf<typeof GuardFailures>;
export function parseSource(file: SourceFile): Result<BabelFile, GuardFailure>;    // @babel/parser, the one parser
// A rule whose parseSource fails returns no hits; the engine notes the failure (`scan failed: parse <path>:<line>`)
// and reports transient.
export const nulByteRule: Rule; export const NUL_BYTE_RULE_ID = "nul-byte";
// A source or text file (ts, js, json, md, css, html, svg, yaml, sh, txt, py and kin) that counts as binary still has
// each NUL reported by line, through nulByteRule.scanBinary.
export function isBinary(bytes: Uint8Array): boolean;
// For rule packs that read the syntax tree (ui-guard): type BabelFile, walk(node, visit), childNodes(node), isNode(value),
// lineOfNode(node), extensionOf(path), SCRIPT_EXTENSION_LIST
// ./leak     LeakTermFailures: Failures<LeakTermPayloads> = defineFailures({...}); LEAK_TERM_FAILURE_KINDS (the kinds and
//            payloads are owned by the leak layer below, so keel-leak-scan names a malformed value with the same kind)
//            export type LeakTermFailure = FailureOf<typeof LeakTermFailures>
//            loadLeakTerms({env?, file?, vocabularyFile?}, {required, minBrandTerms, minTerms?}): Result<LeakTerms, LeakTermFailure>
//            kinds: absent, unreadable, not_base64, not_utf8, header, end_line, count, bad_line, short_term, below_minimum, self_check
//            (every loaded term must catch an in-memory plant); below_minimum carries {found, required, counted: "brand" |
//            "terms"}: minBrandTerms counts brand terms, minTerms the terms of every class, both only when a source is there; file is the envelope as plain text, vocabularyFile holds
//            `v`/`t` lines and `#` comments only. The sources are merged, not alternatives. The untracked file is optional:
//            nothing at its path counts as not given, so one config names a local file for developers and reads the
//            env value in CI. A source that is there but unreadable or malformed fails closed even when terms are
//            optional; a missing vocabularyFile is `unreadable`; with neither env nor file, `required` gives `absent`.
//            In the envelope a missing or malformed end line is `end_line`, and a malformed term line is `bad_line` or
//            `short_term` with its line number in the decoded text (the header is line 1) before any `count` mismatch.
//            Each message names a source, a line number or a count, never a term.
//            leakRule(terms, {minTermLength?: 4, exempt?}): LeakRule (carries terms and exempt); leakPlant(); LEAK_RULE_ID = "leak"
//            types LeakTerms {brand, vocabulary, token}, LeakRule, TermSource ("env" | "file" | "vocabularyFile")
//            scanTarball(tgz, terms, {exempt?}) and scanCommitMessages(root, range | {sinceRemotes}, terms, {exempt?, env?}):
//            GuardReport (git runs with `env`, default the process environment, and never with KEEL_LEAK_TERMS)
//            LEAK_TERMS_ENV = "KEEL_LEAK_TERMS"; `exempt` takes the scope, author and repository from dev-config/keel.json, the only exempt terms;
//            '// leak-ok: <reason>' (the marker after //, #, /* or <!--) exempts vocabulary, tokens, home paths and emails,
//            never brand, private keys or credentials (no comment makes a pasted secret safe to publish); the opener must sit outside every string, template and regex literal, `#` counts only at the line start or
//            after a space, `//` after a colon is a URL, so the words in a string, opener included, exempt nothing. Vocabulary and tokens split at camelCase and acronym boundaries.
//            The credential class is guards' own detection list of well-known token shapes, each a fixed prefix with a
//            fixed or minimum length, anchored so it is not part of a longer word (a hyphen before a token is a
//            boundary, and so is one after it unless the shape's own characters include hyphens): GitHub (gh[pousr]_ + 36, github_pat_
//            + 60 or more), GitLab (glpat- + 20 or more), npm (npm_ + 36), AWS access key ids (AKIA or ASIA + 16), Slack
//            (xox[abpr]- + 10 or more), Stripe live keys (sk_live_ or rk_live_ + 24 or more), Google API keys (AIza + 35),
//            Anthropic (sk-ant-<kind><nn>- + 80 or more) and OpenAI (sk-proj-, sk-svcacct- or sk-admin- + 40 or more).
//            The README lists exactly these. It stays separate from log's redaction shapes: detection must be precise,
//            because a false hit blocks a push, while redaction may err wide. Test-mode keys, JWTs and bare sk- keys are
//            left out for that reason; a consumer covers another shape with its own Rule and plant.
// ./timing   TIMING_REASONS = ["behaviour-under-test","fixture-latency","poll-interval"]; type TimingReason; fixedSleepRule; wallClockBoundRule
//            TIMING_TEST_PATHS = ["**/test/**","**/tests/**","**/__tests__/**","**/*.test.*","**/*.spec.*"]: both rules
//            carry it as their `paths`, so they guard tests only; `{ ...fixedSleepRule, paths }` moves one.
//            fixedSleepRule counts a wait of N > 0 ms: setTimeout resolving an enclosing `new Promise` or calling a test's
//            `done` callback (a parameter of the function passed to it/test or a before/after hook), timers/promises
//            setTimeout (named or namespace import), `<x>.waitForTimeout(N)`, and a file-local helper whose whole body
//            is one of these, at each call site. setInterval and other timer callbacks are not sleeps.
// ./owners   ownerRule(o: OwnerRuleOptions {id, pattern, scope, allow, owner, hint, issue?, extensions?, reasons? = OWNER_REASONS = ["migration"]})
//            ambientRule({allow, reasons?}) (no reasons: not ledgerable); AMBIENT_RULE_ID = "ambient"
//            ambientRule flags Date.now, Math.random, setTimeout, fetch, process.env outside system implementations and ./node entries:
//            member reads (also through globalThis, window, global, self), the bare names read in any way (called, passed,
//            stored, defaulted to), destructuring (`const { env } = process`), and the same values imported from node:process
//            or node:timers, wherever they occur: namespace bodies, enum initializers and decorator arguments included.
//            Names resolve by scope: a local `fetch` hides the global only where it is visible. Types read nothing.
// ./snapshot SnapshotFailures: Failures<{ drift: {path: string; diff: string}; missing: {path: string}; update_in_ci: {path: string};
//              unreadable: {path: string; reason: string}; unwritable: {path: string; reason: string} }>
//              = defineFailures({ drift: z.object({path: z.string(), diff: z.string()}), missing: z.object({path: z.string()}),
//                update_in_ci: z.object({path: z.string()}), unreadable: z.object({path: z.string(), reason: z.string()}),
//                unwritable: z.object({path: z.string(), reason: z.string()}) })
//            (missing: no file; unreadable: a file is there but cannot be read; unwritable: an update failed; reason is the fs code)
//            export type SnapshotFailure = FailureOf<typeof SnapshotFailures>
//            compareSnapshot({path, actual, update: boolean, ci: boolean}): Result<{ written: boolean }, SnapshotFailure>
//            snapshotFlags(env): SnapshotFlags {update, ci}   // SNAPSHOT_UPDATE_ENV = "KEEL_SNAPSHOT_UPDATE"; =1 updates;
//            CI set to any value but empty, 0 or false (any case) refuses any update: CI services set true, 1 or their name
// ./testing  guardFixtures (offender + clean pair per built-in rule); expectCaught(rule, plant)
// bin: keel-guard [--config guard.config.ts] [--tarballs <dir>] [--commits <range>]
//      the config's default export is a GuardConfig; --tarballs and --commits reuse its leakRule; exit 0, 1, or 2 (transient)
//      the config loads as an ES module through Node's type stripping ("type": "module", or a .mts config whose
//      local TypeScript imports are .mts too); when it fails to load, the bin prints the error's name, first message
//      line and code, with a module-type hint when Node read it, or a local module it imports, as CommonJS; a --tarballs directory that cannot be read is named apart from one without a .tgz
//      -h, --help prints the usage and exits 0
// bin: keel-leak-scan [--root <dir>] [--rev <commit>] [--range <a..b> | --since-remotes <commit>] [--terms-optional]
//      [--min-terms <n>] [--min-files <n>] [--help]; a range is two revisions joined by .. or ...;
//      reads KEEL_LEAK_TERMS, GITHUB_EVENT_NAME and GITHUB_EVENT_PATH; the compiled form of src/leak-scan/main.ts (see Leak contract)
```
- **Depends on**: result and `@babel/parser` (with `@babel/types` for its node types); zod as a peer, for the failure sets. The leak layer (`src/leak-scan/`) depends on nothing. **Injected seams**: the terms sources, merged (env var, optional untracked file, and committed vocabulary file), the file source (`git ls-files` or glob), and the rules, ledgers and plants from the consumer's `guard.config.ts`. **Conformance kit**: `./testing` provides guardFixtures and expectCaught, so custom rules are checked the same way. The engine's tests port mobile-code's timing-scan and NUL cases and nestfinder's leak-guard cases. One case is a file with a stray NUL and a brand word, which must give two findings. Another is a scanSources parse failure, which must report `transient`.
- **Built**: every subpath is node (tooling). Globs match dotfiles like other files, so `**/*.env` covers `a/.env`; consumer-check's workspace patterns follow the package manager's rule instead and are kept apart (see its section). Git mode lists `git ls-files -co --exclude-standard`; glob mode walks the file system and lists symbolic links without following them. In both modes a symbolic link is scanned as its target path, by the rules that read every file (`"*"`). A file that cannot be read is still checked by path and makes the report transient. The package's `tsconfig.build.json` also sets the `keel-source` condition: the workspace builds packages in parallel and typechecks before building, so a package that imports another workspace package resolves its source, not a `dist` that may not exist yet.
- **Leak contract**: the leak rule has one implementation, a dependency-free layer in `src/leak-scan/`. It imports only `node:` built-ins and its own files and uses erasable syntax only, so Node runs it from source with no install and no build. It owns the matcher (normalisation, term and generic classes, the leak-ok marker, raw-byte brand search, the self-check), the terms envelope and its failure kinds and payloads, the binary test and NUL lines, every git read (the working listing, the index and tree listings, batched blob reads, commit messages, always without the terms variable), the repository scan and the CI event inputs. Inside it, expected failures are plain values with a closed kind. The engine, `./leak` and the `keel-guard` bin build on it: `loadLeakTerms` lifts its failures into a Result unchanged, `leakRule`, `scanTarball` and `scanCommitMessages` use its matcher and git reads, and the engine takes `isBinary`, the NUL lines and the git listing from it. Two tests hold the claim: one walks the entry's import graph and fails on anything but `node:` built-ins and files inside the folder, and one copies the folder alone into an empty directory and runs help and a real scan of a fixture repository there; CI runs both on Node 22.18 and 26. How it runs, and the contract both entries keep:
  - `src/leak-scan/main.ts` is the command line. keel runs it with plain `node`: CI's `leak` job extracts the folder from the base ref with `git archive` before any install (the head copy, with a log line, when the base has none), so a pull request cannot change the code that reads the secret. Its flags are `--root`, `--rev` (the tree of a commit instead of the working tree), `--range` or `--since-remotes` (the messages of a range, two revisions joined by `..` or `...` with anything else a usage error, or of the commits reachable from a revision and on no remote), `--terms-optional` (fork pull requests), `--min-terms` (every class counted, default 1) and `--min-files` (default 1). `GITHUB_EVENT_NAME` and `GITHUB_EVENT_PATH` add a pull request's range, title, body and head branch, or a merge group's range; an explicit range wins.
  - The package ships the same file compiled as the bin `keel-leak-scan`, because Node does not strip types under `node_modules`. The compiled folder `dist/leak-scan/` imports nothing outside itself either, so a consuming repository can run the same scan before its own install by unpacking the published tarball and running `node package/dist/leak-scan/main.js`. A consumer that wants ledgers, publisher exemptions or tarball scans uses `keel-guard` with `leakRule` instead.
  - The command scans the tracked files (`git ls-files -s`, or `git ls-tree -r` of `--rev`), never untracked ones, and numbers withheld paths by that listing; `keel-guard` numbers them by `git ls-files -co --exclude-standard`. It prints an unusable terms value as `KEEL_LEAK_TERMS unusable: <kind>: <what is wrong>`, with the same kinds as `loadLeakTerms` and a line number or count where one applies. Before it reads anything it checks, in order, that `--root` names a directory, that the directory is in a git repository, that `--rev` names a tree and that every revision of the commit selection names a commit; each failure prints its own line naming the flag (or the event's range), never the value or git's standard error, which the command discards.
  - `KEEL_LEAK_TERMS` is one base64 line of UTF-8: `keel-leak-terms/1`, then one term per line as `b <brand>` (case-insensitive substring), `v <vocabulary>` (token prefix after normalisation) or `t <token>` (whole token, the only class allowed under the minimum length of 4), then `end <n>`. A malformed value fails closed. Only `--terms-optional` (fork pull requests, which receive no secrets) lets an absent value fall back to the generic rules.
  - It scans tracked paths and contents (the lockfile with its integrity hashes blanked), the commit messages of a range, and a pull request's title, body and branch. The generic rules (home paths, emails, private keys, credentials) always run, and every run plants one offender per loaded term in memory first.
  - A file counts as binary only when it is not valid UTF-8, or holds more than 16 NULs and more than 1 percent NULs; brand terms are still searched in its raw bytes (Latin-1, and UTF-16LE from an even or an odd offset), and a stray NUL in a text file is its own finding.
  - A finding prints location, line and rule class, never the matched text; no other rule's finding prints the text of a line the leak rule hit. A path that itself matches prints as `path#N`, its line in the file listing (the tracked listing for the command, `git ls-files -co --exclude-standard` in guards' git mode, its position among the sorted files scanned, after include and exclude, in glob mode and in-memory scans). Exit 0 is clean, 1 a hit, 2 misconfigured or a failed scan.
- **Lineage**:
  - nestfinder `scripts/guards/leak-guard.ts`, `dist-guard.ts`, `leak-guard.test.ts`: keeps injected terms, brand terms as substrings, vocabulary as token prefixes, the leak-ok marker and scanning build output. It fixes two problems: a NUL in the first 8 KB used to skip the file (line 164), and EXEMPT_PREFIXES and the import rules were hardcoded (the import rules move to oxlint). Brand terms are injected (an env var or an untracked file), the guard fails closed without them, and it adds tarball and commit-message scans.
  - mobile-code `test-support/test/timing-scan.ts`, `timing-waits.ledger.ts`, `owners-scan.ts`, `canonical-owners.ledger.ts`, `scripts/check-no-nul-bytes.mjs`: keeps the @babel/parser AST scan, the shrink-only ledger, the closed reasons, the draining issue per row, plants and comment blanking. Two engine clones and a script become one engine.
  - ui-guard's scanner (LedgerRow with `due`, the transient flag, scanSources over in-memory files): folded into this engine. The oxc-parser base and the no-platform-globals rule are dropped; dev-config's oxlint-neutral owns that ban.
  - agent-conformance's snapshot check and the pg-test catalog snapshots: their gate is compareSnapshot. The structured agent diff stays with its owner, agent-contract `./testing/snapshot`.
- **Not included**:
  - nestfinder's importViolations: covered by oxlint no-restricted-imports.
  - A jscpd duplication gate: measured duplication is 0.17 percent, and owner rules catch the real re-derivations.
  - mobile-code's CSS mirror rule: it is product-specific.

### consumer-check

- **What it is**: This is the small published check every keel-consuming repository runs. It reads pnpm and npm files, workflows and Dockerfiles, and needs no network. It also ships keel-link and keel-unlink for local iteration against watched `dist`.
- **Public surface**:
```ts
export const CONSUMER_CHECKS = ["no-local-links", "exact-pins", "pnpm-settings", "node-pins",
  "action-pins", "image-pins", "deploy-preconditions", "adoption-file", "link-state"] as const;
export type ConsumerCheckId = (typeof CONSUMER_CHECKS)[number];
export interface CheckFinding { readonly check: ConsumerCheckId; readonly where: string; readonly message: string }
export const KEEL_SCOPE: string;           // the scope of consumer-check's own name, which the workspace check holds to dev-config/keel.json
/** .keel/check.json (optional) */
export const CONSUMER_CONFIG_FILE = ".keel/check.json";
export interface ConsumerConfig { readonly scopes: readonly string[];    // default: [KEEL_SCOPE]
  readonly pinnedImages?: readonly { pattern: string /* image name, matched literally */; files: readonly string[] }[] }
export const consumerConfigSchema: z.ZodType<ConsumerConfig>;
export const ConsumerCheckFailures: Failures<{ missing_manifest: {path: string}; unreadable: {path: string; reason: string};
  invalid_config: {path: string; issues: string[]} }>;   // the repository could not be judged
// unreadable: a file or folder the checks need exists but cannot be read or listed (permissions, a directory,
//   I/O) or parsed
//   (YAML that yaml refuses to expand included); only a missing file counts as absent
export type ConsumerCheckFailure = FailureOf<typeof ConsumerCheckFailures>;
export function checkConsumer(root: string): Promise<Result<readonly CheckFinding[], ConsumerCheckFailure>>;
// ./adoption  (.keel/adoption.json)
export const ADOPTION_FILE = ".keel/adoption.json";
export const ADOPTION_STATUS = ["planned", "adopted", "declined"] as const;
export interface AdoptionEntry { package: string /* full name */; status: (typeof ADOPTION_STATUS)[number]; issue?: string; reason?: string /* required when declined */ }
export const adoptionSchema: z.ZodType<readonly AdoptionEntry[]>;     // each package at most once
// ./link      LINK_STATE_FILE = ".keel/link-state.json"; LinkState, LinkEntry, linkStateSchema, readLinkState(root)
//             LinkFailures: Failures<{ not_a_keel_checkout; not_repository_root; unknown_package; not_installed; already_linked;
//               not_linked; unreadable; io }>
//             repositoryRoot(dir): string   // the workspace root above a workspace package, else dir's own repository
//             keelLink(root, keelDir, packages): Result<{ state: LinkState; added: readonly LinkEntry[] }, LinkFailure>
//               on a standing link to the same checkout it adds the entries the state does not list yet
//             already_linked: { path; keelDir }   // a standing link that cannot be added to: another checkout's, or one in a workspace package
//             keelUnlink(root): Result<{ restored; untouched; skipped }, LinkFailure>
// A dependency is the package it installs: an npm:<name>@<range> alias counts as <name>. An override targets the
//   last package of its key: a>b, a/b and **/b all target b.
// no-local-links: no link:, file: or portal: spec, override or lockfile entry for a listed scope; in pnpm-lock.yaml
//   that covers importers, the top-level overrides, and snapshots and packages (their dependencies, a key naming a
//   local spec, a directory resolution)
// exact-pins: zod and every scoped package exact (catalog: specs resolved); no override for a listed scope
// pnpm-settings (pnpm only): pnpm-workspace.yaml against the pnpm-settings.yaml of the installed dev-config
//   (node_modules of the root, else of a workspace package; read, never copied). A template scalar must match; a
//   template list or map must keep every entry and may gain more. Each allowBuilds value is a boolean with a
//   trailing reason comment. Each listed scope is in minimumReleaseAgeExclude (a scope the template lists is
//   reported by the template comparison only, once). dev-config not installed fails, and the message tells a
//   missing dependency (add it) from a declared one not installed (run the install).
// node-pins: .node-version, .nvmrc, devEngines.runtime and Dockerfile FROM node:<x.y.z> (ARG defaults substituted;
//   FROM <stage> is the stage) agree, and every engines.node range admits that version; a pin that is not a full
//   x.y.z (node:22-alpine) fails
// action-pins: every remote uses: pinned by full commit SHA, one SHA per action
// image-pins: in each listed file the image appears, every reference has a digest, one digest across the files. A
//   reference is the name with a digest anywhere, with a tag after image:, container:, FROM or in an ARG default,
//   or bare after image:, container: or FROM; the same word as a key, a value, a URL part (host:port included)
//   or an argument (postgres:5432) is not one. So a tagged name without a digest in a shell line goes unseen
// deploy-preconditions: a caller of k3s-publish runs on push only, no job it needs has an if:, and a merge_group
//   workflow calls node-gate. A call is a job-level uses: whose path ends in k3s-publish.yml / node-gate.yml (.yaml
//   too), remote or local; a step-level uses: runs an action and is not a call
// adoption-file: present and valid; every scoped dependency is adopted, every adopted package is a dependency
// link-state: .keel/link-state.json present in the root or in any workspace package (a keel-link left behind) fails
// bins: keel-check [root] (exit 0 clean, 1 findings, 2 not judged) | keel-link <keel-dir> <pkg...> | keel-unlink
//   each answers -h/--help with usage and exit 0, and refuses an unknown flag or a wrong argument count with
//   usage and exit 2 before acting, and both are answered before anything a link can replace loads. A bin whose
//   dependencies cannot load, or that stops on an unexpected error, exits 2 with what to do, never 1 and never a
//   stack trace; keel-unlink names the restore by hand, not itself
```
- **Depends on**: result, zod and yaml. The bins run on the copies the consumer installed, which a local link may have replaced, so each bin's entry imports only Node's own modules and loads its body dynamically: a failure to load is exit 2 that names the local links the bin resolves through (for each name under `node_modules/<scope>`, the nearest entry above the bin's own folder, wherever it is run from) and the next step. keel-unlink's body (`link-state.ts`: the state file, the repository root, the restore) and the argument rules load without result and zod: they import their types only, check the state file's shape by hand (`linkStateSchema` wraps that check) and build failures as `Failures.make` builds them, so keel-unlink undoes a link of result to a checkout that does not load, which in an npm repository is the copy the bins load. **Injected seams**: the repository root only, so there is no `./testing` subpath. **Conformance kit**: paired pnpm and npm fixture repositories per check, each paired with the finding it must produce. The fixtures are small invented repositories written to a temp folder from a clean pair plus one patch per case.
- **Workspace patterns and file discovery**: workspace patterns (`pnpm-workspace.yaml` `packages`, npm `workspaces`) follow the package manager's rule, not guards' file globs: they expand segment by segment over directories that hold a `package.json`, each name matched by consumer-check's own segment matcher (`*`, `?` one character, `[ab]` and `[!ab]` classes, `{a,b}` alternatives), case-sensitively on every platform as pnpm does, `!` patterns exclude, and a wildcard never enters dot folders, `node_modules` or `dist`. Workflows, local actions and Dockerfiles are found by name under the same skips, and an unlistable folder is an `unreadable` failure. guards' matcher and walker answer another question (every file of a tree a rule reads, dotfiles included, failures thrown), so consumer-check does not depend on guards. guards matches with Node's `path.matchesGlob`, which ignores case in wildcard segments on macOS and Windows; consumer-check does not use it, because a workspace pattern must pick the same packages on every platform. Parsed JSON and YAML are `ParsedObject` (members `unknown`, narrowed by each check), not base's `JsonObject`: nothing validates a whole document, and YAML yields values JSON has not.
- **What files cannot show**: the squash merge setting and the required checks of the merge queue are repository settings, outside the files, so deploy-preconditions checks the workflow half only.
- **pnpm-settings and dev-config's workspace test**: the comparison has one owner, consumer-check's `src/pnpm-settings.ts`, and it knows no setting of its own: every key and value comes from the template the consumer has installed, so a change to dev-config's template reaches every consumer with its next dev-config update, and keel-check runs after the install. keel's own workspace is a consumer like any other: consumer-check's `test/pnpm-settings.test.ts` holds keel's root `pnpm-workspace.yaml` to the template of the dev-config installed there, so dev-config needs no comparison of its own.
- **keel-link**: it replaces the package's entries under `node_modules` (the root and each workspace package) with a symlink to the package directory in the keel checkout, and never runs `pnpm link`, so no committed file changes and measurement 2 does not constrain it. A pnpm entry is a symlink and is recreated on unlink; an npm entry is a directory, moved aside under `node_modules/.keel-link/` and moved back. The state file is written before anything changes, so an interrupted link can be undone; the failure names the entry, the OS reason and `keel-unlink`. keel-link and keel-unlink act on the repository root: the bins resolve it with `repositoryRoot` from any folder inside it, and the library functions refuse a workspace package or an inner folder (`not_repository_root`) before changing anything. keel-unlink also undoes a state file found in a workspace package, and reports each entry as restored, untouched (a link cut off mid-way never reached it) or skipped (an install replaced it). A package named twice (short and full) is linked once.
- **Adding to a standing link**: keel-link while a link stands adds to it, and one keel-unlink undoes the whole link. Decided: an entry is the unit, so an entry the state lists already is left as it is (naming a linked package again adds nothing and exits 0), and an entry an install has added since is linked. A package counts as installed when the state lists one of its entries or one is on disk. A link to another checkout is refused as `already_linked` (payload `path` and `keelDir`, the checkout the link points at), with the next step: add from that checkout, or unlink and link everything from the other; the same checkout named by another path is accepted. keel-link resolves the checkout to its real path (every symbolic link resolved) before anything else, and both the entries it links and the state's `keelDir` use that path, so they always agree. The checkout is checked before the standing link, so a path that is no keel checkout is `not_a_keel_checkout` whether a link stands or not. A state left in a workspace package is `already_linked` too, since an add writes the root's state only. `already_linked` therefore means a standing link this call cannot join, not any standing link. The new state (earlier entries, then the new ones) is written before anything changes, and the earlier entries are never touched, so after any failure they are still linked. On a failure the state is written again with exactly what is on disk: the earlier entries, the ones linked so far, and the failing entry if it was already moved aside or removed. If that second write fails, the fuller state still restores everything, since keel-unlink leaves an entry never reached as it is. A first link that changed nothing leaves no state. Every half-way message names `keel-unlink`, and also running the same `keel-link` again when the failing entry was never touched, which finishes the link because the entries linked so far are listed and left as they are; a touched entry is listed and only keel-unlink puts it back. keel-unlink is unchanged, so it still loads without result and zod.
- **Lineage**:
  - mobile-code `test-support/test/ci-image-pins.test.ts` and nestfinder's `ci.yml` digest-equality step: the copies of the digest check become one image-pins check, where an empty match fails.
  - mobile-code `.github/workflows/deploy.yaml` header: the rule "deploy without re-testing only when PRs are up to date" becomes a mechanical check.
  - `file:../` dependencies between the author's repositories: no-local-links takes a scope list, and keel-link keeps its state in a gitignored file that CI rejects. Trying a package before its first release uses the same rule: the README's steps install packed tarballs from a registry on the loopback address (run with Verdaccio, never added as a dependency), so `keel-check` passes with every check as it is and `.keel/check.json` has no allowance for local packages. Each trial publishes a Changesets snapshot version (`changeset version --snapshot`, in a copy of the checkout): every unreleased build is otherwise the same version, and pnpm serves a version it has seen from its metadata cache and store, so a new build under it installs old code while the check passes. Publishing uses a token from the registry's user endpoint, which needs no interactive terminal. The no-local-links finding for a local spec names that README section.
  - The Node toolchain selector in mobile-code stays there; node-pins covers coherence of the pins.
- **Not included**:
  - A partial adoption status: owner rules with ledgers express it.
  - A cross-repository dashboard: reporting is a `gh` search over the adoption files.
  - Automatic version bumps: Renovate does them.
  - An allowance for `file:` or tarball dependencies, or any relaxing of a check, for packages not released yet: a local registry serves them, and its one setting (a scoped registry line in a gitignored `.npmrc`) is read by no check.

### toolkit-check

- **What it is**: toolkit-check enforces keel's own package conventions. It is a private package in `keel/tools` and is never published. It owns the schema of the `keel` package.json field and checks every package against the committed package map, `keel-map.json` at keel's root, which holds name, domain, layer, purpose, wave, home and dependsOn (`{name, only?, dev?, optional?}[]`). `only` names the subpaths or artifacts a dependency is limited to; `optional` marks an optional, lazily loaded edge. Until toolkit-check exists, `scripts/check-workspace.ts` asserts packed exports, condition order, the condition in every package tsconfig, the scope in package names and the fixed groups.
- **Public surface**:
```ts
export const LAYERS = ["foundation", "core", "adapter", "kit", "surface", "tooling"] as const;
export type Layer = (typeof LAYERS)[number];
export const PLATFORMS = ["neutral", "node", "browser", "react-native"] as const;
export type Platform = (typeof PLATFORMS)[number];
export interface KeelManifest {                   // package.json "keel"
  readonly layer: Layer;
  readonly platforms: Readonly<Record<string, Platform>>;   // per subpath; "." required
  readonly seams?: readonly string[];                       // requires ./testing and ./testing/<seam> each
  readonly fixedGroup?: string;                             // must match .changeset/config.json
}
export const keelManifestSchema: z.ZodType<KeelManifest>;
export interface MapDependency { readonly name: string; readonly only?: string; readonly dev?: true; readonly optional?: true }
export interface MapEntry { readonly name: string; readonly domain: string; readonly layer: Layer; readonly wave: number;
  readonly home: string; readonly dependsOn: readonly MapDependency[] }   // keel-map.json is MapEntry[]
export const keelMapSchema: z.ZodType<readonly MapEntry[]>;
export const TOOLKIT_CHECKS = [
  "layering",        // layer >= highest layer any subpath imports, type-only included; tooling only as a dev
                     // dependency of runtime packages; published subpaths never import tooling
  "platform",        // foundation/core root neutral; adapter, kit, surface and tooling may mix platforms per
                     // subpath; each subpath's imports match its declared platform
  "cycles", "unique-names",   // across the workspace and keel-map.json; map layer == manifest layer
  "map-deps",        // manifest dependencies, peerDependencies and devDependencies on keel packages equal the map's dependsOn
  "waves",           // wave(dep) <= wave(pkg), optional edges excluded
  "testing-subpath", // declared seams export ./testing and ./testing/<seam>
  "fake-owner",      // no package defines a fake of a seam it does not own (tooling kits may re-export;
                     // composition of owners' fakes allowed)
  "packed-exports",  // packed manifest has no keel-source condition; every target exists
  "files", "readme-sections", "catalog-only",
  "peer-foundation", // result, base, log, zod are caret peers
  "engines-floor",   // each declared floor has a CI leg
  "api-diff",        // packed .d.ts vs last published; any diff needs a changeset
  "changeset-present", "action-pins", "fixed-groups",
] as const;
export interface CheckFinding { readonly check: (typeof TOOLKIT_CHECKS)[number]; readonly where: string; readonly message: string }
export function checkToolkit(root: string, o: { base: string; packedDir: string }): Promise<readonly CheckFinding[]>;
// bin (workspace only): pnpm check:toolkit
```
- **Depends on**: result, guards and zod. **Injected seams**: the repository root, git base ref and packed-tarball directory, plus a registry read for api-diff only. **Conformance kit**: `test/fixtures` holds one fake workspace per check, each with the finding it must produce. Examples include an upward type-only import, a node import in a neutral root, a `./testing` subpath importing a tooling package, a duplicate name, a manifest dependency missing from the map, a non-optional dependency in a later wave (an optional, lazy one passes), a `./testing/clock` outside base, a leftover source condition, a floor without a CI leg, and two SHAs for one action.
- **Lineage**:
  - mobile-code `ci-image-pins.test.ts`: keeps the rule that a pinned value checked across its repeats must be non-empty first. This is generalised to action SHAs and engines floors.
  - nestfinder `scripts/guards/dist-guard.ts`: its refusal to scan nothing becomes packed-exports and files, checked on the real tarball.
  - leeway `.github/workflows/ci.yml` lines 19 and 189: keeps SHA pins with version comments. Two SHAs for one action now fail.
- **Not included**:
  - Publishing it: only keel follows these conventions.
  - A committed API snapshot: with isolatedDeclarations, the packed `.d.ts` is the API.
  - API Extractor: TypeScript 7 has no JS compiler API.
  - A static check of write paths: `base/paths` plus review covers it.

### file-lock

- **What it is**: This is keel's only cross-process lock. It has a 0600 holder record. Staleness is judged in one of two declared modes: pid evidence, or progress (heartbeat). Release is by token. It never throws, never leaves a lock nobody can reclaim, and carries no supervisor exit codes. Device leases are not locks; proc/lease owns them.
- **Public surface**:
```ts
export interface LockHolder { readonly pid: number; readonly host: string; readonly instanceId: string;
  readonly startedAt: number; readonly token: string; readonly label?: string; readonly childPid?: number }
export type Liveness = { readonly mode: "pid" }
  | { readonly mode: "progress"; readonly staleAfterMs: number; readonly autoHeartbeatMs?: number };
export interface LockOptions {
  readonly path: string; readonly liveness: Liveness;
  readonly label?: string;             // e.g. a redacted target host, never a URL or secret
  readonly orphanAfterMs?: number;     // default 10_000
  readonly isAlive?: (pid: number) => boolean;   // EPERM counts as alive
  readonly host?: string; readonly pid?: number; readonly instanceId?: string;  // default: once per process
  readonly clock?: Clock; readonly random?: Random; readonly logger?: Logger;
  readonly beforeReclaim?: () => void; // test seam
}
export const LockFailures: Failures<{
  contended: { holder?: LockHolder };
  unusable: { path: string; errno: "EACCES" | "EROFS" | "ENOSPC" | "ENOTDIR" | "EPERM" | "EIO" | "other" };
  aborted: {};
}>;
export type LockFailure = FailureOf<typeof LockFailures>;
export interface LockHandle { readonly token: string; readonly holder: LockHolder; readonly lost: boolean;
  heartbeat(): boolean; setChild(pid: number): void; release(): void /* sync, exit-handler safe; no-op unless ours */ }
export function tryAcquire(o: LockOptions): Result<LockHandle, LockFailure>;
export function acquire(o: LockOptions & { pollMs?: number; signal?: AbortSignal;
  onWait?: (holder: LockHolder | undefined) => void }): Promise<Result<LockHandle, LockFailure>>;
export function readHolder(path: string): LockHolder | undefined;
export function describeHolder(h: LockHolder): string;  // "pid 123 on <host> since ..., <label>"
// ./testing        fileLockContract: Contract<{ dir: string; options(p: string): LockOptions; probe: FakeProbe }>
//                  describeFileLockConformance(make, api)
// ./testing/probe  fakeProbe({ host, pid, instanceId, alive: Set<number> }): FakeProbe   // isAlive/host/pid options
```
- **Mechanics**:
  - The lock is a directory created by `mkdir`, which is atomic.
  - `holder.json` is written inside it at 0600 by temp file plus rename.
  - A reclaim goes through a reclaim mutex (`<path>.reclaim`) and re-reads the holder before moving a stale lock aside.
  - A progress heartbeat touches the holder file's mtime, and progress is judged from that mtime. The holder record has no heartbeat field; measurement 4 decides whether one is needed.
  - When autoHeartbeatMs is set, `base.every` drives an unref'd heartbeat.
- **Precedence**: the same rules apply in every mode, and the first match wins.
  1. Our host and pid, with another instanceId: this is a previous life (for example a restarted container), so reclaim.
  2. Our host, pid and instanceId, with another token: contended, because there is no re-entrancy.
  3. Same host, and both pid and childPid are dead: reclaim.
  4. Pid mode: a live pid or childPid holds, and a foreign host always holds.
  5. Progress mode: an mtime older than staleAfterMs is reclaimed even if the pids look alive. A foreign host is judged on progress only.
  6. A missing or unreadable holder record is held while the directory is younger than orphanAfterMs, then reclaimed.
- **Depends on**: result, base, log, and contract-kit for `./testing` only. **Injected seams**: probe (isAlive, host, pid, instanceId), Clock, Random (tokens), Logger and beforeReclaim. `keel.seams` is `['probe']`, with the fake at `./testing/probe`; there is no fake lock, and consumers use the real lock on a temp directory. **Conformance kit**: fileLockContract runs one case per precedence row, plus these cases:
  - two acquirers give one winner;
  - two waiters reclaiming one stale lock give one winner;
  - a SIGKILLed wrapper with a live child keeps the lock until the child dies;
  - a foreign-token release is a no-op, and a reclaimed handle reports `lost`;
  - EACCES, EROFS and ENOSPC give `unusable` with a typed errno;
  - an abort while waiting gives `aborted`;
  - the holder file is 0600.

  It runs on the fake probe and fake clock, and also on a real tmpfs and on the macOS home volume.
- **Lineage**:
  - Designed new: release compares a token instead of a pid, and failures are typed instead of thrown.
  - mobile-code `daemon/src/plugins/ship-lock.ts`: keeps the progress evidence table, never throwing, the unref'd heartbeat and 0600. The unlink-plus-`wx` reclaim race (lines 86-95) is closed by the mutex.
  - mobile-code `daemon/src/daemon-lock.ts:85-106`: its reclaim-own-pid rule is generalised by instanceId.
  - Designed new: a lock keeps the holder name, releases only its own record, stores a target as a label rather than a URL, and treats EPERM as alive.
  - Designed new: the typed errno and the injected probe.
  - Its users are event-log-file, cli-pin, test-gate, proc, browser (profiles) and the mobile-code daemon lock and ship lock.
- **Not included**:
  - flock or fcntl: unreliable on network home directories, lost on fork, and they give no holder for a "waiting on X" message.
  - Cross-host locks: the deploy rule is one replica per profile.
  - Supervisor exit codes: these stay in the daemon and in infra.
  - A wait-timeout kind: the caller passes an AbortSignal.

### ci-workflows

- **What it is**: This package holds the reusable GitHub Actions gates for pnpm and uv repositories, the scheduled Renovate workflow and keel's internal release workflow. It is versioned as a private Changesets package, `workflows@x.y.z`. Every gate exposes one aggregate required job named `gate`, and no job has an `if:`.
- **Public surface**:
```yaml
# <owner>/keel/.github/workflows/node-gate.yml@<sha>  # workflows@x.y.z
inputs:
  working-directory: ".";  scripts: "typecheck lint format:check test build"
  floor-nodes:       ""    # space-separated Node versions; `test` runs on each (every declared engines floor)
  postgres-image:    ""    # image@sha256 (pg-kit's pinned test image)
  postgres-env / postgres-settings / db-setup / env: ""   # {{port}} expands; ALTER SYSTEM + restart
  squawk:            ""    # glob of migration SQL files linted with a pinned squawk
  shell:             ""    # globs: bash -n + shellcheck, then *.test.sh
  image-smoke:       ""    # JSON [{file, target?, run?}], buildx, cache only, no push
  guards:            true  # keel-guard + keel-check + pnpm dedupe --check
  runs-on: '"ubuntu-24.04"';  timeout-minutes: 15
secrets: { leak-terms: { required: false } }   # exported as KEEL_LEAK_TERMS; passed explicitly, never inherit
# triggers: pull_request, merge_group, push to main (the push run fills the pnpm cache)
# jobs: check | floor | image-smoke | gate (needs all; if: always() only here)

# uv-gate.yml: working-directory, steps "ruff-check ruff-format pytest" (ty opt-in), postgres-*, runs-on;
#   uv sync --locked; Python from .python-version; aggregate job 'gate'
# renovate.yml: scheduled, self-run Renovate with dev-config/renovate.json; no hosted app reads the repositories
# release.yml (keel only): changesets version PR -> build -> pack -> check:toolkit (packed) ->
#   keel-guard --tarballs -> publish with provenance (OIDC, no token) -> tag <pkg>@<v>; workflows@<v>;
#   PR label 'snapshot' -> pr-<N> dist-tag. Publishing starts with this workflow.
```
- **Depends on**: dev-config, guards, consumer-check, and toolkit-check (release.yml only). **Injected seams**: the caller's package.json scripts and pyproject, explicitly passed secrets, and runner labels (usually `vars.CI_RUNS_ON`). **Conformance kit**: keel's own `ci.yml` calls node-gate through a local path with every input set, including a floor leg, a fixture shell script, a Dockerfile and a fixture migration for squawk. A fixture Python project calls uv-gate with Postgres. action-pins runs over all of these files.
- **keel's gate until node-gate exists**: `.github/workflows/ci.yml` has the jobs `check`, `floor`, `leak` and `gate`, actions pinned by commit SHA, `permissions: contents: read`, checkouts without persisted credentials, and Node and pnpm read from `devEngines` in `package.json`.
  - `check` runs `pnpm install --frozen-lockfile`, `pnpm check`, then `changeset status --since=HEAD^1` on a `fetch-depth: 2` checkout. HEAD is the pull request's merge commit or the queue's squash commit, so its first parent is the base; a depth-1 checkout fails with the same exit code as a missing changeset.
  - `floor` runs on Node 22.18.0 with `pnpm_config_node_version=22.18.0` and `pnpm install --frozen-lockfile --no-runtime`, and fails unless pnpm's scripts report that version. Without `--no-runtime` pnpm downloads the development pin and runs every script on it; without the variable it checks engines against the pin.
  - `leak` installs nothing: it runs the scanner from the base ref (the head copy when the base has none) with the secret passed to that one step. Fork pull requests run it with `--terms-optional`; same-repository pull requests, queue runs and pushes require the terms.
- **Lineage**:
  - nestfinder `.github/workflows/ci.yml`: keeps the digest-pinned pgvector service, role URLs, the max_connections restart, db setup scripts, `bash -n`, `*.test.sh`, the smoke target and `vars.CI_RUNS_ON` with its fallback. All of these become inputs.
  - mobile-code `.github/workflows/test.yaml`: keeps the rule against job-level `if:` (a skipped job blocks the PR under an unexpanded name) and image smoke builds.
- **Not included**:
  - Duration sharding and the CI failure summary: they stay in mobile-code until a second consumer appears.
  - npm support in node-gate: consumers use pnpm.
  - An `up-to-date` job: repositories land through a squash merge queue, which lands exactly the commit it tested.
  - A Python library: Python is shared by git tag plus subdirectory once a second consumer exists, and uv-gate is the only Python piece.

### test-gate

- **What it is**: test-gate runs a repository's full test command under a lock shared by every clone and worktree of that repository on the machine, or one machine-wide lock with `--pool global`. It sizes Vitest workers from idle cores and keeps Vitest's temp files out of `/tmp` and `node_modules`. It starts the command through proc's process-group spawn, so a killed wrapper's child is accounted for and stopped.
- **Public surface**:
```ts
import type { SpawnGroup } from "proc";
// bin: keel-test-gate [--pool <name> | --pool global] -- <command> [args...]
export const GATE_ENV = "KEEL_TEST_GATE";                      // "1" inside a gated run
/** Normalized origin URL, else the git common dir: shared by clones and worktrees. */
export function poolKey(cwd: string): string;
export function gateLockPath(paths: { state: string }, pool: string): string;   // <state>/test-gate/<pool>.lock
export function runGated(argv: readonly string[], deps: {
  paths: { state: string; cache: string }; spawn?: SpawnGroup; logger?: Logger;
}): Promise<number>;                      // child exit code; 128+signal; 127 when the command cannot start
export interface WorkerInputs { readonly cpus: number; readonly load1: number; readonly gated: boolean }
/** Gated: up to cpus-1, never below half; ungated: at most half, at least 2. */
export function pickWorkers(i: WorkerInputs): number;
// ./vitest
export function resolveWorkers(o?: { env?: Record<string, string | undefined>; argv?: readonly string[];
  cpus?: number; load1?: number; logger?: Logger }): number | undefined;   // --maxWorkers / VITEST_MAX_WORKERS win
export function ciTimeouts(env?: Record<string, string | undefined>): { testTimeout?: number; hookTimeout?: number };
export function useSweptTmp(o?: { dir?: string /* <cache>/test-gate/tmp */; maxAgeMs?: number }): string; // idempotent
export function tempDir(prefix: string): string;
export function gateDefaults(): { maxWorkers?: number; testTimeout?: number; hookTimeout?: number };
```
- **Depends on**: file-lock (pid mode, with the child pid recorded), proc (spawnGroup, its `SpawnGroup` type and group kill), base (`./paths`) and log, with `vitest` as an optional peer for `./vitest`. It is built after proc within wave 4. **Injected seams**: spawn (`SpawnGroup`), env, paths, Logger, and the cpu count and load average. **Conformance kit**: table tests for pickWorkers, poolKey (SSH and HTTPS origins give one key; a worktree and its main checkout give one key), ciTimeouts and resolveWorkers. useSweptTmp is tested for idempotence, an out-of-repo location and a path short enough for a unix socket. The lock behaviour is covered by fileLockContract.
- **Lineage**:
  - mobile-code `vitest.config.ts:123` (static `'50%'`): load-aware sizing replaces the static fraction.
  - The platform repository's backend-typescript maxWorkers guidance now points to pickWorkers.
- **Not included**: queueing across repositories by default. One long suite would block others, and load-aware sizing already shares the CPU.

### k3s-publish

- **What it is**: k3s-publish is the reusable workflow that publishes an app to the k3s server. Its home is the platform repository, next to `infra/k3s`. It builds images by source commit and pins every image by digest in the kustomize overlay. It renders the app's secrets and database roles, validates the full render against the cluster's Kubernetes version and the operators' CRD schemas, pushes the manifests as an OCI artifact and moves the channel tag that Flux follows. There is no keel-deploy CLI.
- **Public surface**:
```yaml
# <owner>/<platform-repo>/.github/workflows/k3s-publish.yml@<sha>   (on: workflow_call)
inputs:
  images:   { required: true }  # JSON [{name, file, target?, context?, build-args?}]
  overlay:  { required: true }  # kustomize overlay path
  channel: ""; artifact: ""; source-ref: ""; tags: "sha"; extra-tags: ""; cache: "registry"
  registry-mirror: true; load-restrictor: "LoadRestrictionsRootOnly"; runs-on: '"ubuntu-24.04"'
  secret-manifest: ""   # path to JSON from `keel-env manifest` (env's SecretManifest)
  secret-store:    ""   # ClusterSecretStore the ExternalSecret reads from
  roles-manifest:  ""   # path to JSON written by pg-kit rolesManifest(RoleSpec[])
  cnpg-cluster:    ""   # Cluster whose spec.managed.roles receives the roles
outputs: { artifact-ref, digests }
# naming: S = source sha, M = manifests sha; images ghcr.io/<owner>/<name>:sha-<S>;
#   artifact tag sha-<S12>[-<M12>]-<channel|none>; flux push --revision "<ref>@sha1:<S>"
# jobs (no job-level if:): images (matrix, push by digest) -> manifests:
#   render: SecretManifest -> ExternalSecret YAML; RoleSpec[] -> CNPG managed.roles patch (both validated with
#     the owning packages' schemas, at versions pinned in infra/k3s) -> kustomize edit set image per digest ->
#   build; fail on any 'unset'; fail unless every built image is pinned ->
#   kubeconform -strict -kubernetes-version <from K3S_VERSION> -schema-location infra/k3s/schemas ->
#   flux push artifact; flux tag <channel>; step summary
# caller contract: push-only workflow; permissions {contents: read, packages: write};
#   per-ref concurrency, no cancel-in-progress; a squash merge queue requires node-gate 'gate'
```
- **Depends on**: ci-workflows (the caller contract), the env SecretManifest JSON, the pg-kit rolesManifest JSON, and in the platform repository: `infra/k3s/versions.env` (with KUSTOMIZE_VERSION and KUBECONFORM_VERSION added), `infra/k3s/schemas` (generated from the pinned ESO, CNPG and cert-manager versions) and `infra/k3s/apps/<app>.yaml`. **Injected seams**: the caller's images, overlay, channel, source-ref, tag mode, cache backend, runner and the two manifests. **Conformance kit**: a fixture app in the platform repository with two images, an overlay that references a parent directory, a SecretManifest and a RoleSpec list. It publishes to a throwaway artifact with no channel and a different source-ref whenever the workflow changes, so the naming, render, pin-count, load-restrictor and CRD validation paths all run for real.
- **Lineage**:
  - the site repository's `.github/workflows/deploy.yml`: keeps SHA pins, `sha-<commit>` tags, the registry cache, the unset guard and the digest count. A hardcoded owner becomes the lowercased owner, sed becomes kustomize edit, and one image becomes a matrix.
  - nestfinder `.github/workflows/deploy.yml`: keeps source-sha naming with both shas in the artifact tag and an overlay that wraps an outside directory.
  - mobile-code `deploy.yaml` and `.github/actions/setup-image-builder`: keeps the absence of conditional jobs, per-ref concurrency, the Docker Hub mirror and the tag modes. A pin-count check catches an image that is built but never pinned.
  - The app-server SecretManifest and realtime-data RoleSpec renderings, which had no owner before, are now owned by this render step.
- **Not included**:
  - A shared kustomize component: per-app manifests differ too much.
  - Repositories under another owner: not supported.
  - Re-testing during deploy: the merge queue precondition makes it redundant.
  - The Litestream freeze and restore rollout: not built until a production SQLite consumer exists.

## Vocabulary shared with other domains

This domain defines the following, and every other domain imports it from here.
- **dev-config**: the presets, the `oxlint-neutral` platform ban, and the publisher in `keel.json` (scope, author, repository).
- **result**:
  - Result, Ok, Err, ok, err, FailureBase, defineFailures, Failures, FailureOf, WireFailure, FailureIn, PayloadMap, PayloadsOf, FailureDefs, MakeArgs, ReservedKey, resultSchema, attempt, InvariantError, isInvariantError, invariant and assertNever.
  - From `./http`: ErrorBody, ErrorBodyOptions and toErrorBody. http-guard, agent-sessions `./http`, the auth packages and log-stream emit ErrorBody, and drive's CLI envelope uses toWire.
- **contract-kit**: Contract, ContractCase, CaseContext, defineContract, runContract, RunOptions, Skip, ContractDefinitionError, TestApi, VitestApi, vitestApi and nodeTestApi. Every seam owner uses these, including event-log (log-feed), log, drive, agent-contract (backend, messages-client, mcp-client-factory), ui-contracts (including highlighter), theme, copy (formatter), and the auth stores.
- **base**:
  - The root types and functions: Json, JsonObject, Cancel, Clock, systemClock, every, Random, systemRandom, randomToken, randomInt, IdSource, systemIds, BackoffPolicy, backoffDelay, retry, RetryDecision, KeyedLane, createKeyedLane, Limiter, createLimiter, LimiterFailures, LimiterFailure, sleep, withTimeout, TimeoutFailures, TimeoutFailure and AbortedFailure.
  - The rate limiter: LimitRule, LimitTicket, RateLimiter, RateLimiterFailures, RateLimiterFailure, WHEN_FULL, memoryRateLimiter, waitForSlot, and rateLimiterContract under `./testing`. http-guard, auth and auth-pairing take a RateLimiter; outbound callers wait with waitForSlot.
  - The fetch and socket seams: FetchLike, WebSocketLike, WebSocketFactory, systemWebSocket, WS_STATE, EventSourceLike and EventSourceFactory.
  - `./pool` ResourcePool, used by browser sharedBrowser.
  - `./paths` keelPaths, KeelPaths, ownDir, ensurePrivateDir, PathFailures and PathFailure. Users include drive (`<config>/drive.json`, `<state>/drive/`), browser (`<state>/browser/`), cli-pin (`<cache>/cli-pin/`) and test-gate.
  - The fakes fakeClock, seededRandom, sequentialIds, fakeFetch, eventSourceHub and webSocketHub. agent-conformance and ui-conformance re-export them.
  - lifecycle.every and jobs.startTicker are built on every. llm-client, structured-call, pg-kit's connectWithRetry and listener, log-stream's follower and pusher, client-health delivery, agent-sessions restarts and auth-pairing's device loop retry through retry; jobs cleanup and push's durable delivery persist their schedule and use backoffDelay directly.
- **guards**: Rule, Finding, LedgerRow (with `due` for ui-guard), runGuard, scanSources, TIMING_REASONS, ownerRule, ambientRule and leakRule. ownerRule is the generic pattern rule consumers use, for example for approval-gate's `as Approval` ban. compareSnapshot (with SnapshotFailures and SnapshotFailure) is used by pg-test, agent-conformance's snapshot gate, and the dev tests of theme and ui-contracts.
- **toolkit-check**: Layer, Platform, the KeelManifest field and `keel-map.json` (MapEntry, MapDependency).
- **file-lock**: LockHolder, Liveness, LockOptions, LockFailures, LockFailure, LockHandle, tryAcquire, acquire and fileLockContract. Users are event-log-file, cli-pin, proc, browser and test-gate.
- **consumer-check**: `.keel/adoption.json` (AdoptionEntry), `.keel/check.json` and the gitignored `.keel/link-state.json`.
- **Names**:
  - Environment: `KEEL_LEAK_TERMS`, `KEEL_TEST_GATE`, `KEEL_SNAPSHOT_UPDATE`, and `KEEL_CONFIG_HOME`, `KEEL_STATE_HOME`, `KEEL_CACHE_HOME`.
  - Export condition: `keel-source`.
  - CI job: `gate`.
  - Deploy naming: `sha-<S>` images and `sha-<S12>[-<M12>]-<channel|none>` artifacts.

This domain imports the following.
- **log**: Logger, which file-lock and test-gate take as `logger?`.
- **proc**: spawnGroup and its `SpawnGroup` type, plus group kill, used by test-gate.
- **env**: the SecretManifest JSON from `keel-env manifest`, used by k3s-publish.
- **pg-kit**:
  - the rolesManifest(RoleSpec[]) JSON, used by k3s-publish;
  - the pinned Postgres test image reference, which callers list under `pinnedImages` and pass as node-gate's `postgres-image`.
- **Design domain**: the Changesets fixed group name for the UI family, declared through `keel.fixedGroup`.

## Measurements before choices are final

1. **TypeScript 7 library preset**: run tsc 7.0.2 over one lib.json package with isolatedDeclarations, rewriteRelativeImportExtensions and declarationMap, then `pnpm pack`. Check that `publishConfig.exports` replaced exports with no `keel-source` entry, and that dist runs on plain Node 22.18 and 26.14. If any flag is unsupported, lib.json drops it, and api-diff falls back to diffing emitted `.d.ts` without isolatedDeclarations.
2. **pnpm 11 link**: settled without a run. keel-link swaps `node_modules` entries itself and never runs `pnpm link`, so what `pnpm link` changes does not affect it; link-state stays the backstop.
3. **Lint and format presets**: time oxlint plus tsgolint type-aware rules on keel. Confirm the oxlint-neutral bans fire on `node:fs` and `document`. Biome 2 extends `@keel-kit/dev-config/biome.json` by package specifier when the preset carries `"root": false`; oxlint's JSON `extends` takes a path only, so consumers extend it through `node_modules`.
4. **file-lock progress evidence**: on APFS, on a container volume and on a network home directory, check that the holder file's mtime moves on heartbeat and is visible to a second process within 1 s. If mtime proves unreliable on any of them, the holder record gains a `heartbeatAt` field rewritten by rename.
5. **test-gate**: run keel-test-gate from three worktrees and one separate clone of a repository at once, and record lock waits, workers and wall time against ungated runs. SIGKILL the wrapper and confirm the child keeps the lock until it exits. Restart a process with the same pid and a new instanceId and confirm it reclaims.
6. **node-gate on nestfinder**: call node-gate from a nestfinder branch with five role URLs, `max_connections=200`, db-setup and squawk. Confirm that the ALTER SYSTEM restart works in a service container and that `test:db` passes as it does today.
7. **k3s-publish end to end**: run it from the site repository, then galley with a SecretManifest and RoleSpec list. Confirm the token can push, that kubeconform passes on the rendered ExternalSecret and CNPG roles, and that Flux picks up the tag. Record the push-to-Ready time against the 212 s baseline.
8. **Registry**:
   - Publish a scratch package normally and as a `pr-N` snapshot with provenance.
   - Confirm that `trustPolicy: no-downgrade` installs both.
   - Confirm that pnpm 11.28.2 honours `minimumReleaseAgeExclude` for the scope, and record what npm does.
   - Confirm installs work without credentials in a Docker build and in a fresh plugin cache.
9. **History leak scan**: run the leak scanner over the full keel history, commit messages included, before any visibility change.

## Decided: registry, visibility, license and npm scope

- keel publishes to public npm from this public MIT repository, under the scope `@keel-kit`, set once in `dev-config/keel.json`.
- It installs without credentials for plugins, Docker builds, other repositories and fresh machines, and gives `trustPolicy` real provenance to check. No vendoring tool is needed.
- The leak scan of packed tarballs, CHANGELOGs and commit messages is the hard release gate, because a leaked word cannot be fully unpublished after 72 hours.
- Nothing publishes until keel's release workflow (`ci-workflows`) exists.
