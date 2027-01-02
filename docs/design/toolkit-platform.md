# Toolkit platform

This domain is keel's base layer and the tooling around it. It provides the conventions every package follows, the error model (`result`), the one conformance-kit form (`contract-kit`), the injected runtime primitives and their only fakes (`base`), and the one cross-process lock (`file-lock`). It also owns the checks that enforce these rules (`guards`, `toolkit-check`, `consumer-check`), the test and CI gates (`test-gate`, `ci-workflows`), the rented machine for one command (`burst`) and the deploy workflow (`k3s-publish`). Every rule is backed by a check that proves it cannot pass vacuously. Packages ship as compiled ESM, version independently and contain no brand names. A fake never drifts from the real implementation, because both run the same contract.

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

**Platforms.** The platform (`neutral | node | browser | react-native`) is declared per subpath in `keel.platforms`. A foundation or core package has a neutral root. It may add thin platform subpaths (`./node`, `./pino`, `./hono`, `./react`) that import only third-party modules and foundation or core keel packages. A `./react` subpath that imports only react counts as neutral. Packages of layer adapter, kit, surface and tooling may mix platforms per subpath (for example a `./vite` node subpath inside a browser package); each subpath's imports match its declared platform. A neutral subpath that uses `AbortSignal` or `AbortController` compiles against lib `es2024` plus `dom`, because TypeScript 7 declares them only in the DOM lib; the neutral lint preset keeps every other DOM global out of the code. Inside one package, tsc cannot keep a neutral root free of Node types while Node subpaths share its build program, because `lib` and `types` apply per program. `keel.platforms` owns which files are neutral. The package's `.oxlintrc.json` extends `oxlint-neutral` and switches the platform rules off only for the files of non-neutral subpaths and the tests (the layout is in dev-config's README); it stays for editor feedback and for the bans on platform globals. toolkit-check's platform check holds the two in agreement: the override lists every entry of a non-neutral subpath, matches no file a neutral subpath reaches and has no glob that matches nothing, and a source that carries `/// <reference types="node" />` or imports a Node module is reached by no neutral subpath and is listed in the override. A file the override lists need not carry the reference, because tsc already fails a build program that uses Node types without it.

**Errors.** Expected failures return `Result<T, E>`, where E is built by `defineFailures` and discriminated on `kind`. Each package declares its failures once, in the annotated form `export const XFailures: Failures<{ kindA: { field: T }; kindB: {} }> = defineFailures({ kindA: z.object({ field: z.T() }), kindB: z.object({}) })` with `export type XFailure = FailureOf<typeof XFailures>` (constant plural, type singular). Failure kinds are written in snake_case (`out_of_range`, `not_directory`), because a kind travels on the wire as `ErrorBody.error`. The annotation names each kind's payload type and is required under isolatedDeclarations; because `Failures` is invariant in its payload map, the compiler checks it against the schemas in both directions. A kind without payload is written `{}`. A package may declare several sets, one per API family. No package redeclares kinds another package owns, and no Result error position uses an inline `{ kind }` object. Code throws only `InvariantError`, and only for bugs. The one exception is contract-kit, which depends on nothing and so throws its own `ContractDefinitionError` for a malformed contract definition (a bug in the caller's test code). Fakes under `./testing` throw what the platform they stand in for throws (a `DOMException`, or fetch's `TypeError` for an unreachable host), so that callers' handling is tested against the real shapes. A status-tagged union is allowed only where the status is domain data: WriteOutcome (`landed | duplicate | scope_gone`), agent-contract Settled, pg-kit MigrateResult and approval-gate ApplyOutcome. result's README lists them. Every HTTP error body is `result/http` ErrorBody. The drive CLI's JSON envelope is the only other wire form.

**Seams.** Dependencies come in through a deps object. Time, randomness, ids, fetch and sockets come from `base`, and logging comes as `logger?: Logger` from `log` in every package that logs. result, contract-kit, base and cron log nothing and take no logger. Only a system implementation or a `./node` entry may read `Date.now`, `Math.random`, `setTimeout`, `fetch` or `process.env`. Fakes of base seams exist only in `base/testing/<seam>`, and other kits re-export them.

**Conformance kits.** Every seam contract is a contract-kit `Contract<S>`. contract-kit is an optional peer of every package whose `./testing` subpath imports it, never a regular dependency: an application that only runs the package does not install a test helper. A seam-owning package exports `<seam>Contract` and a thin `describe<Seam>Conformance(make, api)` from `./testing`, and puts its fakes in `./testing/<seam>`. A wrapper takes `(make, api, o?)` in that order. Composing owners' fakes into one instance is allowed and is not defining a fake. A suite that needs a browser, a device or a real engine may accept `vitestApi` only.

**Naming.** Package names are kebab-case and unique across keel, under one npm scope, `@keel-kit`, that is configured once in dev-config (`keel.json`); toolkit-check's publisher check fails on a package name outside it. The publisher is set once in `keel.json` (scope, author, repository); each package manifest repeats `author` and `repository`, and the same check holds them equal to it. No project, client, machine or person name may appear in a package name, in code, schemas, defaults or fixtures; guards' leak rule enforces this.

**Machine paths.** Machine paths come from `base/paths`. Each package writes only under `<root>/<package or CLI name>/`. Credentials, sessions, locks and leases go under state, never under cache. Directories are created 0700 and secret files 0600, written by temp file plus rename.

**Schemas and releases.**
- zod 4 is a peer dependency and validates every boundary: wire, file, env, recipe and CLI JSON.
- Packages ship compiled ESM with `.d.ts` and declaration maps, and version independently. `files` lists `dist` and `src`, so the maps resolve to the shipped source.
- result, base, log and zod are caret peers inside keel and exact pins in apps.
- The default engines floor is `>=22.18.0`. Raise it when an API or dependency needs a newer runtime. The [Node support policy](../ARCHITECTURE.md#node-support) applies to both SQLite packages. The guards package follows its Babel 8 dependency, `^22.18.0 || >=24.11.0`.
- CI runs a test leg on each declared floor and on the development pin (Node 26.14.0, TypeScript 7.0.2, pnpm 11.28.2). The floor legs today are Node 22.18.0 and 24.11.0, guards' second floor; toolkit-check's engines-floor check fails a floor without one. The floor legs are node-gate's `floor-nodes` in keel's `ci.yml`.
- Inside the keel workspace only, exports carry the `keel-source` condition pointing at `src/*.ts`, as the first key of every export entry: with `types` first, tsc reads a stale `dist`. The condition is switched on in two places for the workspace itself: each package's tsconfig files (`customConditions` in `tsconfig.json`, and in `tsconfig.build.json` once the package imports another keel package, because the build is type-checked before any `dist` exists) and the root `vitest.config.ts` (`ssr.resolve.conditions`, listed with Vite's defaults because the option replaces them, and inline projects with `extends: true`). A test that starts a package's source in a child process sets it there as well: `--conditions=keel-source` on the Node command line (consumer-check's bins, contract-kit's node:test runner), or `resolve.conditions` in a fixture Vitest config (contract-kit). The presets stay condition-free. pnpm replaces `exports` wholesale with `publishConfig.exports` when packing, so `publishConfig.exports` is a full copy of the map without the condition, and toolkit-check's packed-exports check asserts that it equals `exports` minus `keel-source`, subpath for subpath.

**Tests.** Tests live in `test/` and the file suffix selects the Vitest project: `*.test.ts`, `*.contract.test.ts` or `*.db.test.ts`. Fixed sleeps and wall-clock bounds are banned. There are no end-to-end suites.

**README.** Each README has the sections Purpose, Install, API, Seams, Testing and Lessons. Lessons records the rules learned in the source implementations, in neutral words.

## Packages

| package | layer | wave | purpose |
|---|---|---|---|
| dev-config | tooling | 1 | Shared tsconfig, oxlint (incl. the neutral-platform ban), Biome and Renovate presets, pnpm supply-chain template, and the single npm scope setting. |
| result | foundation | 1 | The error model: Result, defineFailures, wire failures, InvariantError, and `./http` ErrorBody as the only HTTP error envelope. |
| contract-kit | foundation | 1 | The one conformance-kit form: Contract<S> of named cases run by runContract under vitest or node:test. |
| base | foundation | 2 | Json and jsonEqual, Clock, every, Random, IdSource, BackoffPolicy with checkBackoffPolicy, retry, KeyedLane, Limiter, RateLimiter, sleep, withTimeout, the fetch and socket seams, `errorCode`, the shared name, path, base64url and markup rules, `./pool`, `./paths`, the `./tar` streaming reader, and the only fakes. |
| guards | tooling | 2 | Whole-tree scanner engine with shrink-only ledgers, anti-vacuity plants, scanSources, built-in leak and timing rules, a dependency-free leak scan command, `./snapshot` compareSnapshot and the `./tarball` reader. |
| consumer-check | tooling | 2 | The check any keel-consuming repository runs (exact pins, no local links, pnpm settings against dev-config's template, coherent Node and image pins, adoption file), plus the keel-link helpers. |
| toolkit-check | tooling | 3 | keel's own package checks: layers and per-subpath platforms, cycles, unique names, map dependencies and waves, ./testing shape, packed manifests, API diff, pins. |
| file-lock | adapter | 3 | The one cross-process lock: pid or progress liveness, the instanceId rule, label, token release, typed denials; it never throws. |
| ci-workflows | tooling | 4 | Reusable CI gates (node-gate with optional squawk, uv-gate), the Renovate workflow and keel's release workflow. |
| test-gate | tooling | 4 | Runs a full test gate under a per-repository machine lock, with idle-core worker sizing and private temp dirs; starts the command through proc's group spawn; lock under `<state>/test-gate/`. |
| burst | tooling | 5 | Runs one command on a rented machine that is deleted afterwards, with the current files but no untracked secrets; the provider is a seam, with Ubicloud built in. |
| k3s-publish | tooling | 7 | Reusable publish workflow for the k3s server: digest-pinned images, validated render including ExternalSecret and CNPG roles, OCI artifact, channel tag. It lives in the platform repository, not in keel. |
| ux-coverage | tooling | 8.5 | Review real journeys across builds and independent worktrees. |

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
"./renovate.json"          // preset for self-run Renovate: catalog, exact pins, SHA-pinned actions, the
                           // ci-workflows tag rule (extractVersion ^@keel-kit/ci-workflows@x.y.z$)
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
  make<K extends keyof P & string>(kind: K, message: string, ...rest: MakeArgs<P[K]>): FailureIn<P, K>;  // data optional when empty or all optional; cause last;
    // an unknown kind, a message that is not a string or data that is not an object is an InvariantError
  is(value: unknown): value is FailureIn<P, keyof P & string>;          // shape check, never instanceof
  toWire(f: FailureIn<P, keyof P & string>): WireFailure<P>;   // kind, message and the declared payload fields, each read through its declared schema,
}                                                                  // so a nested key the schema does not declare stays in memory; never the cause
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

- **What it is**: base holds the injected primitives every package takes instead of reaching for globals: time, randomness, ids, backoff and retry, per-key ordering, concurrency limits, rate limits, timeouts, the fetch and socket seams, a warm-resource pool and machine paths, deep JSON equality, and a streaming tar reader. Its root also owns the small rules more than one package checks or writes the same way: plain names, safe relative paths, key-order-free JSON text, base64url and attribute escaping. It contains the system implementations and the only fakes of these seams. A consumer that needs only time takes `Pick<Clock, "now">`. base logs nothing, so it takes no logger. Its root also carries systemIds (so no caller builds its own IdSource from crypto) and every's `onError` (so a rejected tick has somewhere to go).
- **Public surface**:
```ts
export type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
export type JsonObject = { [k: string]: Json };  export type Cancel = () => void;
/** Deep equality of JSON values; key order ignored, a key whose value is undefined counts as absent, arrays in order. */
export function jsonEqual(a: unknown, b: unknown): boolean;
/** JSON.stringify with object keys sorted at every depth; toJSON honoured, undefined when JSON.stringify's would be, __proto__ kept as an own key. */
export function stableStringify(value: unknown, indent?: number): string | undefined;
export function encodeBase64url(bytes: Uint8Array): string;                      // no padding
/** undefined for a character outside the url-safe alphabet, a lone trailing character or non-zero trailing bits;
 *  padding tolerated only when it completes a multiple of 4. Linear in the text. */
export function decodeBase64url(text: string): Uint8Array | undefined;
export function escapeAttribute(text: string): string;        // &, ", ', < and > escaped for a quoted attribute or element text
/** One segment [A-Za-z0-9][A-Za-z0-9._-]*, at most maxLength (whole, >= 1): for a name a person types and sees. */
export function isPlainName(name: string, o?: { readonly maxLength?: number /* 64 */ }): boolean;
/** '/' separated, not empty, no empty, "." or ".." segment, no backslash, NUL, leading '/' or drive prefix; ./tar uses the same rule. */
export function isSafeRelativePath(path: string): boolean;
/** setTimeout calls fn once, never synchronously and never before ms; negative or NaN counts as 0, Infinity never fires. */
export interface Clock { now(): number /* epoch ms */; setTimeout(fn: () => void, ms: number): Cancel }
/** A delay past the platform timer limit (2^31 - 1 ms) is waited out in steps, so it never fires early. */
/** Itself a Clock (referenced timers), and callable: systemClock({ unref: true }) for timers that do not hold a Node process. */
export interface SystemClock extends Clock { (o?: { unref?: boolean }): Clock }
export const systemClock: SystemClock;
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
/** The validation backoffDelay runs, on its own, so a policy taken in options is refused at construction. InvariantError when malformed. */
export function checkBackoffPolicy(p: BackoffPolicy): void;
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
/** The one way to read a thrown platform error's string code ("ENOENT"); undefined for no object, no code, a
 *  code that is not a string, or a code getter that throws. Never throws; neutral. */
export function errorCode(thrown: unknown): string | undefined;
// ./pool        class ResourcePool<R extends {close(): Promise<void>}>({clock: Pick<Clock, "now">, idleMs}): use({key, group, mint, isStale?, keepOnError?}, body),
//               exclusive(group, body), closeIdle(), closeGroup(g), closeAll(), warmKeys. Starts no timers; keys never exposed in errors.
//               Groups are serialized on a KeyedLane; a key belongs to one group, and using it under another is an InvariantError.
//               A failed close is swallowed (base logs nothing). closeAll lets calls already made run, then closes them; use or
//               exclusive called after closeAll is an InvariantError.
// ./paths (node) keelPaths(env: Readonly<Record<string, string | undefined>>, o: { home: string }): KeelPaths
//               ignoredPathVariables(env, roots?: readonly (keyof KeelPaths)[]): readonly { name: string; value: string }[]   // set but not absolute, so keelPaths ignores them
//               export interface KeelPaths { readonly config: string; readonly state: string; readonly cache: string }
//               ownDir(root: string, name: string): string; ensurePrivateDir(path: string): Result<string, PathFailure>  // 0700
//               ensurePrivateDir never follows a link at the last segment: a link or another user's directory is
//                 not_owned and left unchanged, so a path in a shared folder such as the system temp folder is safe
//               keySegment(key: string): string   // any key as one file-name segment: [a-z0-9.-] kept, every other character
//                 (upper case and _ included) _hh per UTF-8 byte, a leading . or - escaped, "" -> "_"; injective, also
//                 case-insensitively; over 64 characters: a prefix of at most 64 + "_h" + 32 hex of SHA-256
//               PathFailures: Failures<{ not_directory: {path: string}; not_owned: {path: string; reason: NotOwnedReason};
//                 unusable: {path: string; errno: PathErrno} }>
//               NOT_OWNED_REASONS = ["symlink", "foreign_owner"]; export type NotOwnedReason = (typeof NOT_OWNED_REASONS)[number]
//               PATH_ERRNOS = ["EACCES", "EPERM", "EROFS", "ENOSPC", "ENOTDIR", "EIO", "other"]; empty or relative env values are ignored
//               export type PathErrno = (typeof PATH_ERRNOS)[number]
//               pathErrno(thrown: unknown): PathErrno   // errorCode mapped onto PATH_ERRNOS, else "other"
//               export type PathFailure = FailureOf<typeof PathFailures>
// ./tar (neutral) readTar(source: ReadableStream<Uint8Array>, visit: (entry: TarEntry) => TarVisit | Promise<TarVisit>,
//               o?: TarReadOptions): Promise<Result<{ entries: number }, TarFailure>>
//               TarReadOptions { gzip?: boolean /* false; the platform's DecompressionStream */; maxHeaderBytes?: number /* 65536 */ }
//               type TarVisit = void | "stop"                 // "stop" ends the read early with success
//               TarEntry { path /* relative, normalised */; type: TarEntryType; mode /* & 0o7777 */; size; linkTarget?;
//                 body: ReadableStream<Uint8Array> }          // body valid inside visit only; what is left unread is skipped
//               TAR_ENTRY_TYPES = ["file", "directory", "symlink", "hardlink", "character-device", "block-device", "fifo"]
//               TAR_UNSAFE_REASONS = ["absolute", "parent", "empty", "backslash", "nul", "through-link", "link-escapes"]
//               TarFailures: Failures<{ malformed: {offset: number; reason: string}; unsafe_path: {path: string; reason: TarUnsafeReason; target?: string /* a refused link target; path is the member */};
//                 oversized: {offset: number; bytes: number; limit: number}; unsupported: {path: string; typeflag: string}; unreadable: {} }>
//               reads ustar prefixes, pax path, linkpath and size, GNU L and K; one entry at a time, each body passed
//               through from the source's chunks, so an archive of any size is read in constant memory
// ./testing/tar  TarMember {name, body?, type?, prefix?, mode?, link?, size?, badChecksum?}; tarArchive(members), tar(record),
//               paxMember(records), gnuLongName(name, "L" | "K"), tarStream(bytes, chunkSize? /* 100 */): fixture archives
//               with real checksums, written as given, hostile members included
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
// ./testing/rate-limiter fakeRateLimiter({clock?: FakeClock /* fresh fakeClock() */, maxKeys? /* 1000 */, whenFull? /* "deny" */}): FakeRateLimiter
//                        FakeRateLimiter = RateLimiter & { readonly clock: FakeClock }; memoryRateLimiter on a fake clock,
//                        not a second limiter; each call returns an independent limiter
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
- **Tar reader**:
  - readTar takes a visitor rather than returning an async iterator, because an iterator cannot end with a typed failure without throwing, and the visitor's scope bounds each body's lifetime.
  - Hostile input ends the read: `unsafe_path` for an absolute path (drive prefix included), a `..` segment, a backslash or NUL, a path below an earlier symlink, or a link whose target leaves the root or passes through an earlier symlink; `oversized` for a pax or long-name header above `maxHeaderBytes`; `malformed` for a bad checksum (signed and unsigned sums are accepted), a bad octal or base-256 number, a bad pax record or an archive cut short; `unsupported` for any other member type (sparse, multi-volume); `unreadable` when the source stream errors, also under the visitor. A throw from the visitor is a bug and reaches the caller.
  - It is as tolerant as tar is: an archive that ends at a header boundary without its two zero blocks reads as complete (gzip catches a cut download), a root `./` entry and pax global headers are skipped, and sizes on members other than files are ignored. A hardlink target is checked as a safe archive path but need not name an earlier entry.
- **Names and keys**: isPlainName validates a name a person types and refuses the rest; keySegment encodes a key that comes from data and never refuses. drive's session and artifact names use isPlainName (artifacts at a maximum of 100, without `..`); proc's leases and holders, cli-pin's locks and test-gate's pool locks name their files with keySegment, which sits in the node `./paths` because it hashes with `node:crypto`.
- **Depends on**: result (caret peer), zod (peer, for the failure sets), plus contract-kit for `./testing` only (optional peer). **Injected seams**: base defines them all (clock, random, ids, fetch, event-source, web-socket, rate-limiter), and `keel.seams` lists exactly these. The rate limiter's test double at `./testing/rate-limiter` is `fakeRateLimiter`, which composes `memoryRateLimiter` with `fakeClock`. **Conformance kit**: `test/*.contract.test.ts` runs every contract against both the system implementation and the fake. That covers systemWebSocket and Node's fetch and EventSource against a local server, on Node 22.18 and 26. Node 22 fires `error` for a refused WebSocket connection and never fires `close`, so systemWebSocket reports readyState CLOSED from the error on, discards send and close there, dispatches close 1006 one macrotask after an error the platform leaves unclosed, drops a late native close, and passes a platform that closes on its own through unchanged. Node's fetch and EventSource meet their contracts as they are on both versions, so their system implementation is the platform's own. Node 22.18 and 26 have EventSource only behind `--experimental-eventsource`, so the root Vitest config passes that flag to the contract project; the real EventSource run is never skipped, and a runtime without it fails the file. The fakes must show the same readyState transitions and event order as the real implementations. `rateLimiterContract` runs against `memoryRateLimiter`, `fakeRateLimiter` and any shared implementation. It covers an atomic multi-rule take, an exact refund, keys and rule names counted apart, a concurrent burst where N parallel takes against limit L give exactly L, a monotonic retryAfter with a take succeeding once it has passed, and deny-when-full versus evict; an implementation without a key cap skips the two full cases with a reason. Table tests check:
  - backoff caps, each jitter mode at seeded values, `null` once maxAttempts calls are made, and maxAttempts 0 refused;
  - retry's call times on the fake clock, a hook delay beyond maxMs, a hook stop, one call at maxAttempts 1, and `aborted` during a wait;
  - waitForSlot waiting retryAfterMs, its maxWaitMs bound and abort;
  - that `every` skips a slow tick;
  - that a rejected lane run leaves the next one unaffected;
  - that the limiter never exceeds concurrency and returns `busy` beyond maxQueue;
  - the pool cases;
  - the `keelPaths` precedence;
  - ensurePrivateDir refusing a symbolic link and leaving it unchanged;
  - jsonEqual over key order, undefined keys and arrays; stableStringify's key order and `__proto__`; checkBackoffPolicy on its own;
  - base64url both ways, with padding, stray characters and trailing bits refused; escapeAttribute;
  - isPlainName, isSafeRelativePath and keySegment over case, escapes, a leading dot, a drive prefix and long keys;
  - readTar over ustar prefixes, pax and GNU names, modes and links, a body streamed in source-sized pieces, each hostile archive refused with its reason, a cut archive, and a source that fails under the visitor;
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
  - `./tar` is designed new, so guards' `./tarball` and cli-pin's install read archives through one reader that refuses hostile paths and links.
  - Copies inside keel moved into the root: event-log's jsonEqual, file-store's and agent-contract's sorted JSON text (stableStringify), push's base64url helpers, lifecycle's attribute escaping, drive's name patterns and cli-pin's relative-path check. Their packages now import base.
- **Not included**:
  - HTTP failure classification: llm-client and other callers classify their own failures and parse Retry-After, and hand both to retry through `shouldRetry`.
  - Filesystem and spawn seams: their owners are file-store and proc.
  - Structured concurrency or an Effect runtime.
  - Time-ordered ids: no need has been seen.
  - A keySegment decoder: no caller needs to map a segment back.
  - Extracting a tar archive to disk: readTar hands out entries, and the caller writes them (cli-pin stages a folder and renames it).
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
//            scanTarball(tgz, terms, {exempt?}): Promise<GuardReport> and scanCommitMessages(root, range | {sinceRemotes}, terms,
//            {exempt?, env?}): GuardReport (git runs with `env`, default the process environment, and never with KEEL_LEAK_TERMS)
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
// ./tarball  interface TarEntry { readonly path: string; readonly bytes: Uint8Array }   // path as the archive holds it, '/'
//            readTarball(source: string | Uint8Array, o?: {label?}): Promise<Result<readonly TarEntry[], GuardFailure>>
//            reads a gzipped tarball (a path or its bytes) in memory through base's `./tar` into its regular files, in
//            archive order, with base's normalised paths (a packed package keeps its `package/` folder); directories and
//            links are skipped, nothing is unpacked to disk and no program runs. Input that cannot be read, is not gzip,
//            is not a whole archive, or holds a path or link base's reader refuses is `unreadable` with `label` as its
//            path (default: the file name of a path, else "tarball")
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
- **Depends on**: result, base (`./tar` for `./tarball`, and `errorCode` for the snapshot gate and the bin) and `@babel/parser` (with `@babel/types` for its node types); zod as a peer, for the failure sets. The leak layer (`src/leak-scan/`) depends on nothing, so it reads error codes and spawns git itself. The snapshot gate writes by temp file plus rename itself, because guards (wave 2) cannot depend on file-store. **Injected seams**: the terms sources, merged (env var, optional untracked file, and committed vocabulary file), the file source (`git ls-files` or glob), and the rules, ledgers and plants from the consumer's `guard.config.ts`. **Conformance kit**: `./testing` provides guardFixtures and expectCaught, so custom rules are checked the same way. The engine's tests port mobile-code's timing-scan and NUL cases and nestfinder's leak-guard cases. One case is a file with a stray NUL and a brand word, which must give two findings. Another is a scanSources parse failure, which must report `transient`.
- **Built**: every subpath is node (tooling). Globs match dotfiles like other files, so `**/*.env` covers `a/.env`; consumer-check's workspace patterns follow the package manager's rule instead and are kept apart (see its section). Git mode lists `git ls-files -co --exclude-standard`; glob mode walks the file system and lists symbolic links without following them. In both modes a symbolic link is scanned as its target path, by the rules that read every file (`"*"`). A file that cannot be read is still checked by path and makes the report transient. The package's `tsconfig.build.json` also sets the `keel-source` condition: the workspace builds packages in parallel and typechecks before building, so a package that imports another workspace package resolves its source, not a `dist` that may not exist yet.
- **Leak contract**: the leak rule has one implementation, a dependency-free layer in `src/leak-scan/`. It imports only `node:` built-ins and its own files and uses erasable syntax only, so Node runs it from source with no install and no build. It owns the matcher (normalisation, term and generic classes, the leak-ok marker, raw-byte brand search, the self-check), the terms envelope and its failure kinds and payloads, the binary test and NUL lines, every git read (the working listing, the index and tree listings, batched blob reads, commit messages, always without the terms variable), the repository scan and the CI event inputs. Inside it, expected failures are plain values with a closed kind. The engine, `./leak` and the `keel-guard` bin build on it: `loadLeakTerms` lifts its failures into a Result unchanged, `leakRule`, `scanTarball` and `scanCommitMessages` use its matcher and git reads (`scanTarball` reads the tarball through `./tarball`), and the engine takes `isBinary`, the NUL lines and the git listing from it. Two tests hold the claim: one walks the entry's import graph and fails on anything but `node:` built-ins and files inside the folder, and one copies the folder alone into an empty directory and runs help and a real scan of a fixture repository there; CI runs both on Node 22.18 and 26. How it runs, and the contract both entries keep:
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
export const KEEL_SCOPE: string;           // the scope of consumer-check's own name, which toolkit-check's publisher check holds to dev-config/keel.json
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
/** The one owner of the action pin rule, used by the action-pins check here and by toolkit-check's. */
export interface TextFile { readonly path: string /* repo-relative, '/' */; readonly text: string }
export interface ActionPinFinding { readonly where: string /* "<path>:<line>", or several joined by ", " */; readonly message: string }
export interface ActionPinsReport { readonly examined: number /* remote uses: read */; readonly findings: readonly ActionPinFinding[] }
export function checkActionPins(files: readonly TextFile[], o?: { requireVersionComment?: boolean }): ActionPinsReport;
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
//   local spec, a directory resolution); an importer's `workspace:` dependency that pnpm links to a member inside
//   the repository is no local link, one linked outside it is
// exact-pins: zod and every scoped package exact (catalog: specs resolved); no override for a listed scope
// pnpm-settings (pnpm only): pnpm-workspace.yaml against the pnpm-settings.yaml of the installed dev-config
//   (node_modules of the root, else of a workspace package; read, never copied). A template scalar must match; a
//   template list or map must keep every entry and may gain more. Each allowBuilds value is a boolean with a
//   trailing reason comment. An explicit minimumReleaseAgeExclude: [] keeps the full delay for every package.
//   Otherwise the list must include every configured scope and every template entry. dev-config not installed fails, and the message tells a
//   missing dependency (add it) from a declared one not installed (run the install).
// node-pins: .node-version, .nvmrc, devEngines.runtime and Dockerfile FROM node:<x.y.z> (ARG defaults substituted;
//   FROM <stage> is the stage) agree, and every engines.node range admits that version; a pin that is not a full
//   x.y.z (node:22-alpine) fails
// action-pins: every remote uses: pinned by full commit SHA, one SHA per action (actions compared case-insensitively);
//   local (./) and docker:// references are not counted; checkActionPins with no options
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
  - `file:../` dependencies between the author's repositories: no-local-links takes a scope list, and keel-link keeps its state in a gitignored file that CI rejects. Trying a package before its first release uses the same rule: the README's steps install packed tarballs from a registry on the loopback address (run with Verdaccio, never added as a dependency), so `keel-check` passes with every check as it is and `.keel/check.json` has no allowance for local packages. Each trial packs a fresh Changesets snapshot version (`pnpm trial`, in a copy of the checkout): every unreleased build is otherwise the same version, and pnpm serves a version it has seen from its metadata cache and store, so a new build under it installs old code while the check passes. Publishing uses a token from the registry's user endpoint, which needs no interactive terminal. The no-local-links finding for a local spec names that README section.
  - The Node toolchain selector in mobile-code stays there; node-pins covers coherence of the pins.
- **Not included**:
  - A partial adoption status: owner rules with ledgers express it.
  - A cross-repository dashboard: reporting is a `gh` search over the adoption files.
  - Automatic version bumps: Renovate does them.
  - An allowance for `file:` or tarball dependencies, or any relaxing of a check, for packages not released yet: a local registry serves them, and its one setting (a scoped registry line in a gitignored `.npmrc`) is read by no check.

### toolkit-check

- **What it is**: toolkit-check enforces keel's own package conventions. It is a private package in `tools/toolkit-check` and is never published. It owns the schema of the `keel` package.json field and checks every package under `packages/*` and `tools/*` against the committed package map, `keel-map.json` at keel's root, which holds name, domain, layer, purpose, wave, home and dependsOn (`{name, only?, dev?, optional?}[]`). `only` names the subpaths or artifacts a dependency is limited to; `optional` marks an optional, lazily loaded edge. A dev edge to dev-config is implied for every package and is not listed in the map. It runs as `pnpm check:toolkit`, the last step of `pnpm check`, after `pnpm build`, because the packed checks read real tarballs: the bin packs every published package into a temp folder when a selected check reads tarballs (packed-exports, files, api-diff). A failed pack prints pnpm's own error; every check that needs no tarball, including the static halves of packed-exports and files, still runs and reports, and the run exits 2. It says to run the build first only when a published package has no dist folder. Packed exports, condition order, the condition in every package tsconfig, the scope and publisher fields and the fixed groups are its checks.
  - It also runs the gate, `pnpm check`: dedupe, typecheck, lint, format, test, build, toolkit, keel-guard and keel-check, in order, stopping at the first that fails. keel-guard and keel-check are the built bins, run in the order of node-gate's guards steps; keel-guard gets the environment as it is, so without leak terms it runs guard.config.ts's generic rules, and a local `.leak-terms` or `KEEL_LEAK_TERMS` only adds terms. With `--changed`, typecheck and test cover only the packages that hold a path changed since the base ref (read like changeset-present, from the same default base) and every package that depends on one through any dependency field. A changed path outside the packages covers every package, except `docs/`, pending changesets, root Markdown and the licence, which no typecheck or test reads. The other steps stay repository-wide; the build stays whole because the packed checks read every tarball. The scope follows declared dependencies, not imports, because tests spawn bins and read fixtures. The test step includes the database projects, which run on `KEEL_PG_TEST_URL`'s server or a container the harness starts (Docker locally); a missing server fails them, and they never skip.
  - Every check counts what it examined, and a check that ran and examined nothing is a finding.
  - One cause is one finding: a failure shared by many packages (an unreachable registry, no workflow, a floor no leg covers) is reported once, with the rest counted. A finding says what to change and stands where the contributor edits.
  - api-diff on a package with nothing published writes a note, not a finding, and the bin prints it, so a workspace with nothing published says so instead of passing silently. A failed registry read is a finding; a read that fails the same way for several packages is one finding.
  - Private packages are never packed or published, so they skip the tarball half of packed-exports, files, api-diff, changeset-present and peer-foundation. Every other check holds them.
  - The workspace cannot be judged at all (a `ToolkitCheckFailure`) only when it has no workspace file, or `keel-map.json` or `packages/dev-config/keel.json` is missing, unreadable or invalid. The bin exits 0 clean, 1 findings, 2 not judged, a failed pack or a usage error.
- **Public surface**:
```ts
export const LAYERS = ["foundation", "core", "adapter", "kit", "surface", "tooling"] as const;
export type Layer = (typeof LAYERS)[number];
export const layerRank: (layer: Layer) => number;   // foundation 0 ... surface 4; tooling, beside the order, -1
export const PLATFORMS = ["neutral", "node", "browser", "react-native"] as const;
export type Platform = (typeof PLATFORMS)[number];
export interface KeelManifest {                   // package.json "keel"
  readonly layer: Layer;
  readonly platforms: Readonly<Record<string, Platform>>;   // per export subpath; "." required when the root is exported
  readonly seams?: readonly string[];                       // kebab-case; requires ./testing and ./testing/<seam> each
  readonly fixedGroup?: string;                             // must match .changeset/config.json
}
export const keelManifestSchema: z.ZodType<KeelManifest>;  // strict: an unknown key is invalid
export interface MapDependency { readonly name: string; readonly only?: string; readonly dev?: true; readonly optional?: true }
export interface MapEntry { readonly name: string; readonly domain: string; readonly layer: Layer; readonly purpose: string;
  readonly wave: number; readonly home: string; readonly dependsOn: readonly MapDependency[] }   // keel-map.json is MapEntry[]
export const keelMapSchema: z.ZodType<readonly MapEntry[]>;
export const KEEL_MAP_FILE = "keel-map.json";
export const TOOLKIT_CHECKS = [
  "manifest",        // every package.json parses and its keel field is valid; a broken package is left out of the rest
  "layering",        // layer >= highest layer any subpath imports, type-only included; tooling only as a dev
                     // dependency of runtime packages; published subpaths never import tooling; the map's runtime
                     // edges obey the same order
  "platform",        // foundation/core root neutral; each subpath's imports (a bin's are node) match its declared
                     // platform; a code entry or bin whose sources cannot be found is a finding; the lint override
                     // of a neutral-root package agrees with keel.platforms (see Platforms); a relative import
                     // into the entry of a subpath or bin of a platform it may not import is one finding at
                     // that import, and the subpath's reach stops there
  "cycles",          // map and manifest edges of every kind, dev and optional included
  "unique-names",    // across the workspace and keel-map.json; folder == name; map layer == manifest, map home ==
                     // "keel" (reported at the map entry)
  "map-deps",        // keel dependencies, peerDependencies and devDependencies equal the map's dependsOn; dev and
                     // optional matched both ways (an optional peer is an optional edge or one limited by only);
                     // a non-dev edge's only is held to the sources: when it names subpaths of the package
                     // itself (contract-kit limited to ./testing), no other subpath or bin reaches a file that
                     // imports the dependency (the finding names the chain and stands at the import to change:
                     // the one into a limited subpath's entry, else the dependency import); when it names
                     // subpaths of the dependency (base limited to ./paths), only those are imported; a subpath
                     // neither package exports is a finding; an only that names an artifact is not held to
                     // imports
  "waves",           // wave(dep) <= wave(pkg) for every non-optional map edge, dev edges included
  "testing-subpath", // declared seams export ./testing and ./testing/<seam>; ./testing exports <seam>Contract and
                     // describe<Seam>Conformance; a ./testing that imports contract-kit has it as an optional peer
  "fake-owner",      // one owner per seam; no package defines a fake of a seam another package declares, found by
                     // place (./testing/<seam>, src/testing/<seam>) and by name (fake<Seam>, Fake<Seam>,
                     // create<Seam>Fake); only a tooling kit may re-export the owner's fake
  "packed-exports",  // publishConfig.exports == exports minus keel-source; the packed manifest has no keel-source
                     // condition and every export and bin target is in the tarball; a pattern target matches
                     // something in the tarball, and the target of every source its keel-source pattern
                     // matches shipped; a finding says per subpath which side lacks it; every bare module a
                     // packed .d.ts imports (or names in a reference types directive) is the package itself, a
                     // Node built-in, or a dependency, peer or optional dependency, and one that ships no
                     // declarations has its @types package listed too
  "files",           // files lists dist and src; every entry shipped something, no test ships, source maps resolve;
                     // a missing or unreadable tarball is a finding
  "readme-sections",
  "catalog-only",    // third-party specs catalog:, peers catalog:peers, keel packages workspace:* (peers workspace:^)
  "peer-foundation", // result, base, log, zod are caret peers
  "engines-floor",   // each floor of every engines.node range has a CI leg on exactly that version. A leg is a
                     // Node version a job selects for an enabled step that runs the tests (a package manager's
                     // test or check script, vitest, node --test, or a local action that does; quoted text is
                     // no command). It is selected by the latest setup step's node-version (a full version or
                     // `${{ matrix.<key> }}`), a node-version-file, or pnpm_config_node_version of the step,
                     // job or workflow; a local action's `${{ inputs.<key> }}` reads the calling step's `with`.
                     // A matrix value no step uses, and a step or job whose `if:` is a literal false, give no
                     // leg. Other expressions are not evaluated and give no leg. A job-level `uses:` of a local
                     // reusable workflow is followed one level with the call's inputs (`with`, else the
                     // declared default): a `${{ inputs.<key> }}` Node takes the call's value, a step running
                     // `pnpm run` over an input's lines runs the tests when a line is a test command, and with
                     // node-gate's floor contract (`floor-nodes`, `floor-scripts`) a computed matrix key passed
                     // as pnpm_config_node_version takes each full version of `floor-nodes`. A reusable
                     // workflow of another repository is not followed
  "api-diff",        // packed .d.ts vs latest published tarball; any diff needs a pending changeset
  "changeset-present", // shipped files changed since the base ref need a pending changeset naming the package;
                     // an empty changeset names nothing and is valid
  "action-pins",     // consumer-check's checkActionPins over workflows and local actions, with requireVersionComment
  "fixed-groups",    // .changeset/config.json "fixed" == the groups keel.fixedGroup declares; each package out of
                     // step is one finding at its package.json leading with the fix; a declared group "fixed"
                     // lacks entirely, or a group in "fixed" none of whose packages declares one, is one finding
                     // at the config
  "source-condition", // keel-source is the first key of every code entry and its target a source under src;
                     // customConditions in tsconfig.json, and in tsconfig.build.json once the package imports keel
  "publisher",       // scope, author and repository from dev-config/keel.json, repeated by every manifest
] as const;
export type ToolkitCheckId = (typeof TOOLKIT_CHECKS)[number];
export interface CheckFinding { readonly check: ToolkitCheckId; readonly where: string /* path[:line] */; readonly message: string }
export interface CheckNote { readonly check: ToolkitCheckId; readonly where: string; readonly message: string }  // e.g. no published baseline
export interface ToolkitReport { readonly findings: readonly CheckFinding[]; readonly notes: readonly CheckNote[];
  readonly examined: Readonly<Partial<Record<ToolkitCheckId, number>>> }
export interface ToolkitCheckOptions {
  readonly base: string;                          // git ref for changeset-present
  readonly packedDir: string;                     // one pnpm pack tarball per published package
  readonly registry: RegistryRead;                // api-diff's baseline
  readonly checks?: readonly ToolkitCheckId[];    // default: every check
}
export const ToolkitCheckFailures: Failures<{ not_workspace: { root: string }; unreadable: { path: string; reason: string };
  invalid: { path: string; issues: string[] } }>;
export type ToolkitCheckFailure = FailureOf<typeof ToolkitCheckFailures>;
export function checkToolkit(root: string, o: ToolkitCheckOptions): Promise<Result<ToolkitReport, ToolkitCheckFailure>>;

export interface PublishedPackage { readonly version: string; readonly tarball: Uint8Array }
export interface RegistryRead {   // undefined when nothing is published (404, or no latest tag)
  latest(name: string): Promise<Result<PublishedPackage | undefined, RegistryFailure>> }
export type RegistryFetch = (url: string, init?: { readonly signal?: AbortSignal }) => Promise<Response>;
export interface NpmRegistryOptions { readonly fetch: RegistryFetch; readonly url?: string /* DEFAULT_REGISTRY */; readonly signal?: AbortSignal }
export const DEFAULT_REGISTRY = "https://registry.npmjs.org";
export function npmRegistry(o: NpmRegistryOptions): RegistryRead;   // packument, then the latest tarball
export const RegistryFailures: Failures<{ unreachable: { name: string; reason: string };
  bad_response: { name: string; status: number }; bad_document: { name: string; issues: string[] } }>;
export type RegistryFailure = FailureOf<typeof RegistryFailures>;
// bin (workspace only): pnpm check:toolkit [--root] [--base <ref>] [--packed-dir <dir>] [--registry <url>] [--check <id>]...
//   default base: the merge base with origin/main or main, else HEAD^1
//   without --packed-dir it packs the published packages when a selected check reads tarballs
//   (packed-exports, files, api-diff); a failed pack still runs the rest and exits 2
// bin (workspace only): pnpm check [--changed] [--base <ref>] [--step <id>]...
//   steps: dedupe, typecheck, lint, format, test, build, toolkit, keel-guard, keel-check; exits 0 passed, 1 a step failed, 2 not run
//   --changed narrows typecheck and test to the changed packages and their dependents; --base also goes to check:toolkit
```
- **Depends on**: result, base (`errorCode`), guards, consumer-check, zod and yaml. action-pins calls consumer-check's `checkActionPins` and adds the version-comment requirement; the packed checks and api-diff read tarballs in memory through guards' `./tarball`, which reads through base's `./tar`. The bin, the gate and changeset-present spawn pnpm and git through `node:child_process` themselves: toolkit-check is wave 3 and proc, the owner of spawning, wave 4. **Injected seams**: the repository root, git base ref and packed-tarball directory, plus `RegistryRead` for api-diff only; the bin passes the platform's fetch to `npmRegistry`. There is no `./testing` subpath: the package is private and has no contract-kit edge, so the in-memory registry and the cases it shares with `npmRegistry` (run against a loopback HTTP server) live in `test/`. **Conformance kit**: `test/fixtures` holds a clean workspace that passes every check, and one overlay per finding, each with the exact list of findings it must produce. Examples include an upward type-only import, a node import in a neutral root, an export entry without keel-source, a lint override that disagrees with `keel.platforms`, a `./testing` subpath importing a tooling package, a duplicate name, a manifest dependency missing from the map, an optional peer against a required map edge, a non-optional dependency in a later wave (an optional, lazy one passes), a `./testing/clock` outside base, a fake declared under its name in another file, a leftover source condition, an export target missing from the tarball, a floor without a CI leg, floor legs read through a call to a local node-gate-shaped workflow (with the caller's `floor-nodes`, the declared `floor-scripts` default and a Node input), two SHAs for one action, and an API that differs from the published one.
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
export interface LockHolderInfo { readonly pid: number; readonly host: string; readonly instanceId: string;
  readonly startedAt: number; readonly label?: string; readonly childPid?: number }   // the holder without its token
export interface LockHolder extends LockHolderInfo { readonly token: string }
export const LockHolderSchema: z.ZodType<LockHolder>;   // the record's file schema; unknown keys are stripped
export const LockHolderInfoSchema: z.ZodType<LockHolderInfo>;   // strips the token
export function lockLabel(text: string): string;   // line breaks as "; ", a URL as LABEL_URL_TEXT, log's credential shapes redacted; idempotent
export const LABEL_URL_TEXT = "[url]";
export type Liveness = { readonly mode: "pid" }
  | { readonly mode: "progress"; readonly staleAfterMs: number; readonly autoHeartbeatMs?: number };
export interface LockOptions {
  readonly path: string;               // absolute; the parent is created 0700 when missing
  readonly liveness: Liveness;
  readonly label?: string;             // e.g. "build of target-a"; recorded through lockLabel, never refused
  readonly orphanAfterMs?: number;     // default 10_000
  readonly isAlive?: (pid: number) => boolean;   // default kill(pid, 0); EPERM counts as alive
  readonly host?: string; readonly pid?: number; readonly instanceId?: string;  // default: systemProbe()
  readonly clock?: Clock;              // judges age, stamps records and heartbeats; default systemClock()
  readonly heartbeatClock?: Clock;     // schedules the auto heartbeat; default systemClock({ unref: true })
  readonly random?: Random;            // mints the 16-byte token
  readonly logger?: Logger;
  readonly beforeReclaim?: () => void; // test seam: inside the reclaim mutex, after the re-read, before the move
}
export interface AcquireOptions extends LockOptions {
  readonly pollMs?: number;            // default 250
  readonly order?: "any" | "arrival";  // default "any": whoever polls first
  readonly signal?: AbortSignal;       // the only way to stop waiting; an already aborted signal gives aborted at once
  readonly onWait?: (holder: LockHolderInfo | undefined) => void;  // without the token; first refusal, then when the holder's token changes
}
export type LockErrno = PathErrno;     // base/paths owns the set, shared with ensurePrivateDir
export const LockFailures: Failures<{
  contended: { holder?: LockHolderInfo };   // never the token: it alone releases the lock
  unusable: { path: string; errno: LockErrno };
  aborted: {};
}>;
export type LockFailure = FailureOf<typeof LockFailures>;
export interface LockHandle { readonly token: string;
  readonly holder: LockHolder;         // as last written by this handle, setChild included
  readonly lost: boolean;              // reads the record; once true, stays true
  heartbeat(): boolean;                // false once lost or released, or when the touch failed
  setChild(pid: number): void; release(): void /* sync, exit-handler safe, idempotent; no-op unless ours */ }
export function tryAcquire(o: LockOptions): Result<LockHandle, LockFailure>;
export function acquire(o: AcquireOptions): Promise<Result<LockHandle, LockFailure>>;
export interface ReleaseOptions { readonly orphanAfterMs?: number /* 10_000 */; readonly clock?: Clock; readonly logger?: Logger }
export type Released = "released" | "deferred" | "gone";
/** No handle needed: the handle's release protocol for a recorded { path, token }; sync, never throws for a
 *  file-system condition; a relative path, an empty token or a non-positive orphanAfterMs is an InvariantError. */
export function releaseByToken(path: string, token: string, o?: ReleaseOptions): Result<Released, LockFailure>;
export function readHolder(path: string): LockHolder | undefined;   // never throws
export function describeHolder(h: LockHolderInfo): string;  // "pid 123 (child 456) on <host> since <ISO>, <label>"
export interface Probe { readonly host: string; readonly pid: number; readonly instanceId: string;
  readonly isAlive: (pid: number) => boolean }
export function systemProbe(): Probe;  // os.hostname, process.pid, an instanceId minted once per process, kill(pid, 0) with EPERM alive
// ./testing
export const STAGED_ERRNOS = ["EACCES", "EROFS", "ENOSPC"] as const;  export type StagedErrno = (typeof STAGED_ERRNOS)[number];
export interface FileLockSubject {
  readonly dir: string;                // fresh and empty per case
  options(path: string): LockOptions;  // must spread in probe and clock
  readonly probe: FakeProbe;
  readonly clock: FakeClock;           // drives every judgement; start it at or before the real time
  readonly unusable?: { readonly [K in StagedErrno]?: string };  // staged lock paths; a missing one fails its case,
}                                      // so the caller skips it with a reason
export const fileLockContract: Contract<FileLockSubject>;
export const describeFileLockConformance: (make, api, o?: RunOptions) => void;
export interface ProbeSubject { readonly probe: Probe; readonly deadPid: number;
  readonly otherLivePid: number /* a live process the probe may not signal */ }
export const probeContract: Contract<ProbeSubject>;
export const describeProbeConformance: (make, api, o?: RunOptions) => void;
// ./testing/probe
export interface FakeProbe extends Probe { readonly alive: Set<number> }   // delete a pid to let it die
export function fakeProbe(o?: { host?: string; pid?: number; instanceId?: string; alive?: Set<number> }): FakeProbe;
//   defaults: host "fake-host", pid 1000, instanceId "fake-instance", alive = {pid}; the given set is kept, not copied
```
- **Mechanics**:
  - The lock is a directory created by `mkdir`, which is atomic. A file at the lock path, or as its parent, gives `unusable` `ENOTDIR`; it is never moved aside.
  - `holder.json` is written inside it at 0600 by temp file plus rename, done here rather than by file-store, which depends on file-lock. A record write that fails removes the directory just made and gives `unusable`, so others do not wait out an orphan.
  - Records, heartbeats and the reclaim mutex are stamped with the injected clock's `now()`, and file times are compared in whole milliseconds.
  - Whoever moves or rewrites a held lock (reclaim, release, setChild) holds the reclaim mutex, the directory `<path>.reclaim`, and re-reads the record inside it. A plain acquire only `mkdir`s a free path and takes no mutex. A mutex older than orphanAfterMs was left by a process that died inside it and is removed once.
  - Reclaim: inside the mutex the lock must be unchanged since it was judged (directory inode, token and heartbeat mtime). beforeReclaim runs there, just before the move. The lock is renamed to `<path>.stale-<token>` and removed. If the directory that moved has another inode, something outside this protocol replaced the lock: it is renamed back and the attempt is `contended`, and when that rename fails it is removed and logged rather than stranded.
  - Release first reads the record and leaves one that is not its own untouched. Inside the mutex it checks the token again, renames the directory to `<path>.released-<token>` and removes it. If the mutex stays busy, or the rename fails, release empties its own record through the descriptor that proved it ours (never by name), so the lock ages out by row 6. Release stays synchronous, with no sleeps.
  - `releaseByToken(path, token)` runs the same release without a handle, for a process that recorded a claim another process took (proc's teardown). A record with another token gives `contended` with that holder; a directory without a readable record gives `contended` without one (a record is written before its token is handed out, so such a lock is never the token's); both are left untouched. A missing lock is confirmed inside the mutex and gives `gone`, so a second release of the same token is `gone` too. A matching record is released inside the mutex (`released`), or emptied through its descriptor when the mutex stays busy or the rename fails (`deferred`, aging out by row 6; a release after that gives `contended` without a holder). A record this process cannot read gives `unusable`. It is synchronous, with no sleeps, and safe in an exit handler. A live handle in another process is not told; it reports `lost` on its next look.
  - A progress heartbeat opens the record, checks the token and moves the mtime through the same descriptor, so a reclaimer's new record is never touched. Progress is judged from that mtime. The holder record has no heartbeat field: measurement 4 found the mtime reliable.
  - A missing record is confirmed inside the mutex before a handle reports `lost`, so a lock moved aside for a moment is not lost. While another process holds the mutex the answer waits for the next look.
  - When autoHeartbeatMs is set, `base.every` drives the heartbeat on heartbeatClock, which is unref'd by default whatever `clock` is passed. Waiting in acquire uses `clock`, which is referenced.
  - `order: "arrival"` puts one empty ticket file per waiter in `<path>.queue`, named by arrival time, and only the oldest live ticket tries the lock. A ticket is marked on every poll; one unmarked for orphanAfterMs, or ten polls if longer, is dropped, and a waiter that resumes gets its place back. It orders only callers that ask for it, and exclusion still rests on the `mkdir` alone.
  - setChild rewrites the record inside the mutex while the token is still ours. While the mutex stays held it records nothing and logs.
  - A record this process cannot read (any errno but `ENOENT` or `EISDIR`, which row 6 judges) gives `unusable`, never row 6, which would reclaim a live lock.
  - A label is written through `lockLabel`: one line, a URL as `[url]` (a `;` that ends the URL's word stays after it, so `curl https://a; sleep 1` reads `curl [url]; sleep 1`), credential shapes redacted, since anyone who can read the lock's directory reads the record.
  - A malformed option is a bug and throws `InvariantError`: a relative path, a `staleAfterMs`, `orphanAfterMs` or `pollMs` that is not positive, an `autoHeartbeatMs` not below `staleAfterMs`, a pid that is not a positive whole number, an empty host or instanceId.
- **Precedence**: the same rules apply in every mode, and the first match wins.
  1. Our host and pid, with another instanceId: this is a previous life (for example a restarted container), so reclaim.
  2. Our host, pid and instanceId, with another token: contended, because there is no re-entrancy.
  3. Same host, and both pid and childPid are dead: reclaim.
  4. Pid mode: a live pid or childPid holds, and a foreign host always holds.
  5. Progress mode: an mtime older than staleAfterMs is reclaimed even if the pids look alive. A foreign host is judged on progress only.
  6. A missing or invalid holder record (absent, not a file, or not a valid record) is held while the directory is younger than orphanAfterMs, then reclaimed.
- **Depends on**: result, base, log (`./redact` for lockLabel's credential shapes), and contract-kit for `./testing` only; zod as a peer, for the holder schema and the failure set. **Injected seams**: probe (isAlive, host, pid, instanceId), Clock, heartbeatClock, Random (tokens), Logger and beforeReclaim. `keel.seams` is `['probe']`, with `probeContract` in `./testing` and the fake at `./testing/probe`; there is no fake lock, and consumers use the real lock on a temp directory. **Conformance kit**: fileLockContract runs one case per precedence row and branch, plus these cases:
  - two acquirers give one winner;
  - two waiters reclaiming one stale lock give one winner (the second runs inside the first's beforeReclaim);
  - a reclaim mutex left by a dead reclaimer is cleared after orphanAfterMs;
  - a SIGKILLed wrapper with a live child keeps the lock until the child dies;
  - a foreign-token release is a no-op that touches nothing beside the lock, and a reclaimed handle reports `lost`;
  - releaseByToken removes a lock whose record carries the token and leaves nothing behind; with another token, or after a reclaim, it gives `contended` and touches nothing beside the lock; during a reclaim of the same lock (run inside the reclaimer's beforeReclaim) it defers and the reclaim wins; against a busy mutex it empties the record and the lock ages out; it leaves a directory without a record to its acquirer; a record it cannot read gives `unusable` `EACCES` and the lock stays;
  - a reclaimed handle neither heartbeats nor records a child;
  - a release that meets a busy reclaim mutex leaves an orphan that ages out;
  - a lock moved aside for a moment is not lost and keeps its heartbeat;
  - setChild records nothing while another process holds the mutex;
  - a record this process cannot read gives `unusable` `EACCES`, never a reclaim;
  - release leaves nothing behind; the holder file is 0600 and the directory 0700;
  - the auto heartbeat keeps a progress lock fresh and stops on release;
  - acquire waits, reports the holder once, and takes the lock once it is released; an abort while waiting gives `aborted`;
  - a path that is not a directory gives `unusable` `ENOTDIR`;
  - EACCES, EROFS and ENOSPC on staged paths give `unusable` with a typed errno.

  It always runs with the fake probe and fake clock, on real directories: under Vitest on `os.tmpdir()` (on macOS, the APFS volume that holds the home folder) and on `/dev/shm` where present, with EROFS and ENOSPC skipped there with a reason; and under node:test, through `test/fixtures/staged-volumes.node.ts`, on a container's tmpfs, read-only and full mounts, where EROFS and ENOSPC can be staged. probeContract holds systemProbe and fakeProbe to one meaning of alive. Real-process tests cover a SIGKILLed wrapper with a live child, a three-process reclaim race, and an auto heartbeat that never holds a process open.
- **Lineage**:
  - Designed new: release compares a token instead of a pid, and failures are typed instead of thrown.
  - mobile-code `daemon/src/plugins/ship-lock.ts`: keeps the progress evidence table, never throwing, the unref'd heartbeat and 0600. The unlink-plus-`wx` reclaim race (lines 86-95) is closed by the mutex.
  - mobile-code `daemon/src/daemon-lock.ts:85-106`: its reclaim-own-pid rule is generalised by instanceId.
  - Designed new: a lock keeps the holder name, releases only its own record, stores a target as a label rather than a URL, and treats EPERM as alive.
  - Designed new: the typed errno and the injected probe.
  - Its users are file-store (the compare-and-swap lock of a JSON document), event-log-file, cli-pin, test-gate, proc, browser (profiles) and the mobile-code daemon lock and ship lock.
- **Not included**:
  - flock or fcntl: unreliable on network home directories, lost on fork, and they give no holder for a "waiting on X" message.
  - Cross-host locks: the deploy rule is one replica per locked directory.
  - Supervisor exit codes: these stay in the daemon and in infra.
  - A wait-timeout kind: the caller passes an AbortSignal.

### ci-workflows

- **What it is**: This package holds the reusable GitHub Actions gates for pnpm and uv repositories, the self-run Renovate workflow and keel's internal release workflow. It is versioned as a private Changesets package; its tag `@keel-kit/ci-workflows@x.y.z` is the version callers pin, and every change to a workflow file needs a changeset naming the package, which the package's `changeset-check` enforces, because the files live outside its folder. Every gate exposes one aggregate required job named `gate`, and no other job of a gate has an `if:`; optional parts switch at step level.
- **Public surface**:
```yaml
# <owner>/keel/.github/workflows/node-gate.yml@<sha>  # @keel-kit/ci-workflows@x.y.z
inputs:
  working-directory: ".";  scripts: "typecheck\nlint\nformat:check\ntest\nbuild"   # one `pnpm run <line>` per line, split
                                                     # into words, no shell; a line naming two scripts fails; never empty;
                                                     # a line whose first word is `$` runs the rest with bash -euo pipefail -c
  floor-nodes:       ""    # space-separated full Node versions; one leg each (every declared engines floor)
  floor-scripts:     "test"  # lines run on each floor leg
  fetch-depth: 1;  node-version-file: "package.json"
  postgres-image:    ""    # image@sha256 (pg-test's POSTGRES_TEST_IMAGE); a service for check and each real floor leg;
                           # a tag without a digest fails
  postgres-db: "postgres";  postgres-password: "postgres"   # the service's database and superuser password
  postgres-env / env: ""   # KEY=VALUE lines; {{port}} expands to the host port read after the restart, and only
                           # with Postgres; GITHUB_, RUNNER_ and ACTIONS_ keys refused
  postgres-settings: ""    # name=value lines: ALTER SYSTEM (the value a psql variable, never SQL text) + restart;
                           # list settings take comma-separated elements
  db-setup:          ""    # lines as in scripts, after install, before the scripts (setup between scripts goes into scripts)
  squawk:            ""    # globs of migration SQL files linted with a pinned squawk
  squawk-scope:      "all" # or "changed": a pull request lints the matched files it adds or changes (HEAD^1, depth 2)
  squawk-config: "";  squawk-exclude: ""   # a config path; rules to skip, refused beside a config's excluded_rules
  shell:             ""    # globs: bash -n + shellcheck, then *.test.sh
  shellcheck-severity: "style"   # style | info | warning | error | off (bash -n and *.test.sh still run)
  image-smoke:       ""    # JSON [{ file: string; target?: string; context?: string; run?: Run; runs?: { run: Run;
                           #   "docker-args"?: string[] }[]; "docker-args"?: string[] }], Run = string | string[]:
                           # one leg per file and context, targets built in order on one builder (shared stages once,
                           # a cache scope per target), cache only, no push; run absent builds only, an array is the
                           # image's arguments ([] its default command), a string runs under /bin/sh -c; every run
                           # gets --rm --network=none, then docker-args from a fixed narrowing list
  guards:            true  # keel-guard + keel-check + pnpm dedupe --check, after the scripts
  runs-on: '"ubuntu-24.04"';  image-runs-on: ""  # image legs; empty uses runs-on
  light-runs-on: '"ubuntu-24.04"'                # plan, gate and placeholder legs
  timeout-minutes: 15
secrets: { leak-terms: { required: false } }   # KEEL_LEAK_TERMS for the keel-guard step only; never inherit
# triggers belong to the caller: pull_request, merge_group, push to main (the push run fills the pnpm cache)
# jobs: plan | check | floor | image-smoke | gate (needs all; if: always() only here); plan turns floor-nodes and
#   image-smoke into matrices, and an empty matrix gets a placeholder leg whose steps skip

# uv-gate.yml: working-directory, steps "ruff-check ruff-format pytest" (ty opt-in), uv-version "0.13.12",
#   postgres-image, postgres-db, postgres-password, postgres-env, postgres-settings, db-setup (`uv run --no-sync
#   <line>`, or a `$` line through bash), env, runs-on, light-runs-on (gate), timeout-minutes; uv sync --locked;
#   Python from .python-version; jobs check | gate
# renovate.yml: self-run Renovate as a GitHub App, scheduled in each consumer's caller (workflow_call) and run by
#   hand in keel (workflow_dispatch); inputs global-extends (dev-config/renovate.json), repositories, log-level,
#   runs-on; secrets RENOVATE_APP_CLIENT_ID and RENOVATE_APP_PRIVATE_KEY; the token is scoped to the listed
#   repositories of one owner; no hosted app reads the repositories
# release.yml (keel only, by hand on main, input action): version-pr (changesets version PR, App token, never
#   publishes) | publish (protected environment `release`, no changeset pending: build -> changeset pack ->
#   check:toolkit (packed) -> keel-guard --tarballs --commits -> publish the same tarballs with provenance (OIDC,
#   no token) -> verify provenance -> push <pkg>@<v> tags) | snapshot (input pull-request: a same-repository PR into
#   main labelled 'snapshot' -> snapshot-build (PR code; no secret, id-token or cache) -> snapshot-publish (main's
#   code: check and scan the pack, pr-<N> dist-tag)). Publishing starts with this workflow once the trusted
#   publishers exist.
```
- **Mechanics**:
  - Postgres runs as a service from the given digest, with a fixed superuser, on an ephemeral port. Settings are applied with `ALTER SYSTEM` and a restart, and the host port is read with `docker port` after the restart, because a restarted container gets a new ephemeral port. The Postgres steps exist three times (node-gate's check and floor jobs, uv-gate's check job): a reusable workflow cannot share steps without a remote composite action pinned to its own commit. They are one text between markers, and a test holds the copies equal.
  - Input values reach the shell only through `env:`, never through an expression inside `run:`. The line runners read their lines into an array first and give each command `/dev/null` as its input, so no command swallows the lines after it. A `$` line is the caller's own shell text, in its place among the others; the other lines never pass through a shell.
  - image-smoke builds the targets of one Dockerfile in one job with `docker buildx build`, so shared stages build once. buildx outside build-push-action needs the cache service's address and token, which reach actions only, so a pinned `actions/github-script` step exports them, the token masked. docker-args come from a fixed list of options that narrow a run; nothing can mount, add a capability, change the network or read the runner's environment.
  - squawk's `--exclude` replaces a config file's `excluded_rules`, so the gate refuses `squawk-exclude` beside a config that lists them. squawk-scope `changed` diffs a pull request's merge commit against `HEAD^1`.
  - Every downloaded tool (squawk, shellcheck) is pinned by version and checked against its SHA-256; setup-uv runs with `require-checksums`.
  - Changesets owns the version of each npm package. Only declared fixed groups move together. The release helper adds a build identity to the calculated versions before building trial or PR artifacts. The stable path rejects prereleases and placeholders. Both publishing paths check packed names, versions and integrity. A repeat installation uses the checked artifacts. The installed CLI reads its own manifest for `--version`, and the UX report and dashboard preserve the generating tool version independently of the product under review.
  - The release's leak scan runs keel-guard through this package with its own `release/guard.config.ts`, which scans every tracked file with the terms required, so the scan needs nothing at the repository root. A release or snapshot run with an empty `KEEL_LEAK_TERMS` fails. `provenance.sh` checks before publishing that an OIDC token is available and no npm token is set, and afterwards that every published version carries a provenance attestation.
  - release.yml is no gate: its jobs choose by `if:` on the action, so only the chosen one asks for the `release` environment's approval. Pull-request code runs only in snapshot-build, which hands its tarballs to snapshot-publish as an artifact.
- **Depends on**: dev-config, guards, consumer-check, and toolkit-check (release.yml only), all as dev edges: the package is private and nothing installs it. **Injected seams**: the caller's package.json scripts and pyproject, explicitly passed secrets, and runner labels (usually `vars.CI_RUNS_ON`). **Conformance kit**: keel's own `ci.yml` calls node-gate through a local path with every input set, including floor legs on 22.18.0 and 24.11.0, Postgres from the pinned image with a setting and db-setup, fixture shell scripts with a test, a Dockerfile and fixture migrations for squawk. A fixture Python project calls uv-gate with Postgres and every step. actionlint and action-pins run over all of these files, and `changeset-check` runs on every pull request. The package's tests hold the gate shape and the inputs the README documents, run each step's script with stand-ins on `PATH`, hold the shell-safety rules and the release's trust split (no id-token, environment or secret in a job that checks out pull-request code), and `test/conformance.test.ts` holds ci.yml's calls to every input of both gates, its triggers without path filters, its single `if:` and the pull-request scope.
- **keel's gate**: `.github/workflows/ci.yml` has the jobs `node` (node-gate), `python` (uv-gate on the fixture project), `analyze` (measure-harness's uv script, which is no uv project), `workflows` (actionlint with its shellcheck pass), `leak` and `gate`, actions pinned by commit SHA, `permissions: contents: read`, checkouts without persisted credentials, and Node and pnpm read from `devEngines` in `package.json`.
  - `node` runs `pnpm install --frozen-lockfile`, then the node-gate scripts `check <scope>`, the copy catalog cost, `changeset:status` and `changeset-check`, on a `fetch-depth: 2` checkout. A pull request runs `check --changed --base HEAD^1`, and its floor legs `check --step test` with the same scope; the merge queue and `main` cover every package, so a break the narrowed run cannot see stops in the queue. The narrowing sits inside the lines: no job is skipped and no trigger is filtered. HEAD is the pull request's merge commit or the queue's squash commit, so its first parent is the base; a depth-1 checkout fails with the same exit code as a missing changeset. Postgres comes from pg-test's image and hands its superuser URL to the database tests as `KEEL_PG_TEST_URL`. squawk reads `.squawk.toml` at the root (transactional migrations; the runner sets lock and statement timeouts) and, on a pull request, lints only the migration fixtures it changes; the queue and `main` lint them all. Postgres serves a database of its own, `keel_ci`.
  - `pnpm check` runs `pnpm build`, then `pnpm check:toolkit`, whose api-diff reads the npm registry, then keel-guard and keel-check.
  - node-gate's `floor` job runs a matrix leg per engines floor, Node 22.18.0 and 24.11.0, each with `pnpm_config_node_version` set to its version and `pnpm install --frozen-lockfile --no-runtime`, and fails unless pnpm's scripts report that version. Without `--no-runtime` pnpm downloads the development pin and runs every script on it; without the variable it checks engines against the pin.
  - `leak` installs nothing: it runs the scanner from the base ref (the head copy when the base has none) with the secret passed to that one step. Fork pull requests run it with `--terms-optional`; same-repository pull requests, queue runs and pushes require the terms.
- **Lineage**:
  - nestfinder `.github/workflows/ci.yml`: keeps the digest-pinned pgvector service, role URLs, the max_connections restart, db setup scripts, `bash -n`, `*.test.sh`, the smoke target and `vars.CI_RUNS_ON` with its fallback. All of these become inputs. Its trial run (measurement 6) added the database name, `$` lines, the shellcheck severity, docker run options and several runs per image, the image runner, and squawk on changed migrations only; its rootless containment job stays a job of its own beside the gate.
  - mobile-code `.github/workflows/test.yaml`: keeps the rule against job-level `if:` (a skipped job blocks the PR under an unexpanded name) and image smoke builds.
- **Not included**:
  - Duration sharding and the CI failure summary: they stay in mobile-code until a second consumer appears.
  - npm support in node-gate: consumers use pnpm.
  - An `up-to-date` job: repositories land through a squash merge queue, which lands exactly the commit it tested.
  - A Python library: Python is shared by git tag plus subdirectory once a second consumer exists, and uv-gate is the only Python piece.
  - Automatic triggers for renovate and release in keel: both start by hand until the GitHub Apps and the registry's trusted publishers exist; arming adds a schedule to renovate and may add a push trigger for version-pr. `publish` never starts on its own.

### test-gate

- **What it is**: test-gate runs a repository's full test command under a lock shared by every clone and worktree of that repository on the machine, or under a named lock with `--pool <name>` (`--pool global` for one machine-wide lock). It sizes Vitest workers from idle cores and keeps Vitest's temp files in one private, swept folder outside the repository and `node_modules`. It starts the command through proc's process-group spawn and records the child's pid in the lock. A gate that receives SIGINT, SIGTERM, SIGHUP or SIGQUIT forwards it to the command's group and stops the group after a grace period; a gate killed with SIGKILL stops nothing, and its command keeps the lock until it exits. Job-control stops (Ctrl-Z) are not forwarded.
- **Public surface**:
```ts
import type { Cancel, Clock } from "base";
import type { Logger } from "log";
import type { Exec, KillGroupOptions, KillGroupOutcome, SpawnGroup } from "proc";
// bin: keel-test-gate [--pool <name> | --pool global] [--keep-dashes] [--] <command> [args...]
//   options end at the first "--" or the first non-option; every later standalone "--" is dropped, unless
//   --keep-dashes passes the command's arguments on as written
//   exit: the command's code; 128+n for signal n (the command's or the gate's); 127 cannot start; 2 usage or fault;
//   -h/--help prints the usage and exits 0
export const GATE_ENV = "KEEL_TEST_GATE";                      // "1" inside a gated run
export const GATE_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP", "SIGQUIT"] as const;
export type GateSignal = (typeof GATE_SIGNALS)[number];
export const GATE_GRACE_MS = 5000;   // after a forwarded signal or the leader's exit: then TERM, KILL one grace later
export interface PoolKeyOptions { readonly exec?: Exec }        // default: proc's boundedExec, git's location variables removed
/** origin as git resolves it (insteadOf applied), as host/owner/repo (lower case, no credentials, port, scheme
 *  or .git); a remote on this machine is followed to its own origin (at most 8 hops); a chain without a network
 *  remote: the real git common dir of its last repository (of a cycle, the smallest); no remote: the real git
 *  common dir; outside git: the real cwd. */
export function poolKey(cwd: string, o?: PoolKeyOptions): Promise<string>;
export function gateLockPath(paths: { readonly state: string }, pool: string): string;   // <state>/test-gate/<keySegment(pool)>.lock
export type KillGroup = (pgid: number, o: KillGroupOptions) => Promise<KillGroupOutcome>;   // proc's killGroup
export interface RunGatedDeps {
  readonly paths: { readonly state: string; readonly cache: string };
  readonly spawn?: SpawnGroup; readonly killGroup?: KillGroup; readonly exec?: Exec; readonly logger?: Logger;
  readonly env?: Readonly<Record<string, string | undefined>>; readonly cwd?: string; readonly clock?: Clock;
  readonly graceMs?: number; readonly pollMs?: number /* file-lock's 250 */;
  readonly onSignal?: (sig: GateSignal, cb: () => void) => Cancel; readonly stderr?: (line: string) => void;
}
export function runGated(argv: readonly string[], deps: RunGatedDeps): Promise<number>;
export interface WorkerInputs { readonly cpus: number; readonly load1: number; readonly gated: boolean }
/** idle = cpus - round(load1). Gated: max(1, floor(cpus/2), min(cpus-1, idle)); ungated: max(2, min(floor(cpus/2), idle)). */
export function pickWorkers(i: WorkerInputs): number;
// ./vitest
export interface ResolveWorkersOptions { readonly env?: Readonly<Record<string, string | undefined>>;
  readonly argv?: readonly string[]; readonly cpus?: number; readonly load1?: number; readonly logger?: Logger }
export function resolveWorkers(o?: ResolveWorkersOptions): number | undefined;   // --maxWorkers / VITEST_MAX_WORKERS win
export const LOCAL_TIMEOUT_MS = 5000; export const CI_TIMEOUT_MS = 15_000;
/** CI_TIMEOUT_MS for tests and hooks when CI is set to anything but "", "0" or "false"; {} locally. */
export function ciTimeouts(env?: Readonly<Record<string, string | undefined>>): { testTimeout?: number; hookTimeout?: number };
export const TMP_MAX_AGE_MS: number;      // 6 h without a change anywhere below an entry
export const TMP_DIR_MAX_BYTES = 60;      // room below for a Vitest folder and a socket name within 104 bytes
export interface SweptTmpOptions { readonly dir?: string; readonly maxAgeMs?: number; readonly clock?: Pick<Clock, "now">; readonly logger?: Logger }
/** dir default <cache>/test-gate/tmp (0700), or <system temp>/ktg-<uid> when only that fits
 *  TMP_DIR_MAX_BYTES (when neither fits, the cache folder is kept and test_gate_tmp_long warned); a relative dir is taken from cwd; a symlink or another user's folder is refused;
 *  sets TMPDIR, TMP and TEMP; idempotent. */
export function useSweptTmp(o?: SweptTmpOptions): string;
export interface TestFinished { readonly onTestFinished: (fn: () => void) => void }   // a Vitest test context
/** removed after the test (with ctx: that test, needed in concurrent tests), or after the file's last afterAll */
export function tempDir(prefix: string, ctx?: TestFinished): string;
export function gateDefaults(o?: ResolveWorkersOptions): { maxWorkers?: number; testTimeout?: number; hookTimeout?: number };
```
- **Mechanics**:
  - Inside a gated run (`KEEL_TEST_GATE=1`) the command runs at once without the lock, so a gated script that calls another never waits on itself.
  - The lock is file-lock in pid mode, labelled `<command line> in <cwd>` (the command line cut to 120 characters), never with the remote URL. The label is one line with no URL and no secret: file-lock's `lockLabel` turns line breaks into `; ` and a URL into `[url]`, and the gate also writes the value of an argument named like a secret (`--token=...`, `--password ...`, `API_KEY=...`) or shaped like a known credential as log's `[redacted]`; redaction runs before the cut. A waiting gate names the holder and the lock's path on stderr. A KEEL_STATE_HOME or cache root that is set but not absolute is ignored with a warning. The gate's own lines (usage, waiting, warnings) go to `stderr`; structured events go to the Logger.
  - Waiting gates get the lock in arrival order (file-lock's `order: "arrival"`).
  - The command leads its own session, so the terminal's signals reach only the gate. The gate forwards SIGINT, SIGTERM, SIGHUP and SIGQUIT to the group. A group still running GATE_GRACE_MS later gets TERM, and KILL one GATE_GRACE_MS after that; a second signal sends KILL at once. A signal during the wait for the lock ends the wait and starts nothing. When the leader exits, the rest of its group is stopped before the lock is released. Ctrl-Z stops only the gate; the command runs on until the gate resumes, because proc's group signals include no job-control stop.
  - A lock or pool that cannot be used is reported with the owner's failure kind and errno (base's PathFailure, file-lock's LockFailure), and the command runs without the lock. A poolKey that fails is reported the same way.
  - `--pool` takes one plain name (base's isPlainName: letters, digits, `.`, `-`, `_`, up to 64), so a named pool never equals a repository key, which always holds a `/`. `global` is a name like any other.
  - useSweptTmp removes an entry only when nothing below it changed for maxAgeMs (symbolic links are not followed). A watch session idle for longer than that with no writes at all can still lose its folder. It judges age by its clock option, the system clock by default.
  - tempDir is keel's one temp-folder helper for tests; cli-pin's tests use it. sqlite-kit and file-store keep their own, because both are wave 3, and file-store depending on test-gate would close a cycle through proc.
- **Depends on**: file-lock (pid mode, with the child pid recorded; lockLabel and LABEL_URL_TEXT for the label), proc (spawnGroup and its `SpawnGroup` type, killGroup, exitCodeOf, and the `Exec` seam with boundedExec, through which poolKey runs git), base (the root: Clock, Cancel, systemClock and isPlainName; `./paths`: keelPaths, ignoredPathVariables (to say that a relative KEEL_STATE_HOME or cache root is ignored), ownDir, keySegment, and ensurePrivateDir, which refuses links and foreign owners) and log (`./redact`: isSecretName, the credential shapes and REDACTED for the label), with `vitest` as an optional peer for `./vitest`, the only file that imports it. It is built after proc within wave 4. **Injected seams**: spawn (`SpawnGroup`) and killGroup, exec (`Exec`, for poolKey), env, cwd, paths, clock, Logger, the gate's signal subscription and stderr, the cpu count and load average, and useSweptTmp's clock. **Conformance kit**: table tests for pickWorkers, resolveWorkers, ciTimeouts, gateDefaults, the bin's arguments (a forwarded `--` dropped, kept with --keep-dashes, pool names), the lock label and remote normalisation (SSH and HTTPS origins give one key; credentials and malformed escapes never reach or break the key). poolKey runs against proc's fake Exec and against real scratch repositories: a worktree and its main checkout give one key, a clone of a repository on the machine shares its key, a clone of a clone keys on the first clone's origin, two repositories that are each other's origin share one key, and an `insteadOf` shorthand keys like the full URL. runGated runs real commands under a real lock: exit codes, the recorded child pid, the default pool, waiting, a nested run, an unusable lock folder and lock, signals before and after the lock is taken, forwarding to every member of the group, escalation, and a group member left behind; a fake command runs through the spawn and killGroup seams. useSweptTmp is tested for idempotence (also when the fallback was inherited), an out-of-repo location, a path short enough for a unix socket, a relative folder, a refused symbolic link and an entry kept for a recent change below it. tempDir is tested in tests, hooks, concurrent tests and at a file's top level. The lock behaviour is covered by fileLockContract.
- **Status**: built and unpublished. keel's own root test script does not run through the gate yet.
- **Lineage**:
  - mobile-code `vitest.config.ts:123` (static `'50%'`): load-aware sizing replaces the static fraction.
  - The platform repository's backend-typescript maxWorkers guidance now points to pickWorkers.
- **Not included**: queueing across repositories by default. One long suite would block others, and load-aware sizing already shares the CPU.

### burst

- **What it is**: burst runs one command on a rented machine and deletes the machine afterwards. test-gate makes heavy commands take turns on one computer; burst is for the command that cannot wait. The bin is `keel-burst`; the provider of machines is a seam, with Ubicloud's HTTP API built in.
- **Public surface**:
```ts
import type { Clock, FetchLike, Random } from "base";
import type { Exec, SpawnGroup } from "proc";
import type { FailureOf, Failures, Result } from "result";
// bin: keel-burst [--size s] [--image i] [--location l] [--hours n] [--setup cmd] [--] <command> [args...]
//      keel-burst --build-image <name> --script <file> | --list | --sweep
//   exit: the command's code; 124 time over; 125 the command did not run; 128+n burst's own signal n; 2 usage
export const BURST_STEPS = ["snapshot", "machine", "connect", "copy", "setup", "image"] as const;
export const BurstFailures: Failures<{ unauthorized: {}; provider: { status?: number }; step_failed: { step: BurstStep }; expired: {}; aborted: {} }>;
export type MachineState = "waiting" | "running" | "stopped" | "leaving";
export interface MachineProvider {        // create, get, list, destroy (a missing machine counts as deleted), stop,
}                                         // capture(name, image), imageState(image), pruneImage(image)
export function ubicloud(o: { token: string; project: string; location?: string; fetch?: FetchLike; baseUrl?: string }): MachineProvider;
export function takeSnapshot(o: { cwd: string; dir: string; exec: Exec }): Promise<Result<Snapshot, BurstFailure>>;
export interface BurstDeps { provider: MachineProvider; clock: Clock; random: Random; dir: string; exec: Exec;
  env: Record<string, string>; signal: AbortSignal; say: (line: string) => void; spawn?: SpawnGroup; remote?: Remote }
export function withMachine<T>(o: MachineOptions, deps: BurstDeps, use: (m: Machine, run: RunRemote, signal: AbortSignal) => Promise<Result<T, BurstFailure>>): Promise<Result<T, BurstFailure>>;
export function runBurst(o: BurstOptions, deps: BurstDeps): Promise<Result<number, BurstFailure>>;   // the command's exit code
export function buildImage(o: ImageOptions, deps: BurstDeps): Promise<Result<void, BurstFailure>>;
export function sweep(provider: MachineProvider, clock: Pick<Clock, "now">): Promise<Result<readonly string[], BurstFailure>>;
// ./testing: providerContract, describeProviderConformance, fakeProvider
```
- **Mechanics**:
  - The files travel as one git bundle of three commits without history: base (where HEAD left origin's default branch), head and tree (the open changes). They are built in a scratch repository that borrows the checkout's objects, so the checkout is never written to. A full bundle of a large repository would carry its whole history; a tar would lose the branch point that checks of changed files need.
  - Untracked `.env` files and private keys are withheld and named. Tracked files always go along.
  - The machine is named `keel-burst-<expiry>-<random>`. The expiry in the name is the whole record: any computer can delete a machine another one left behind, and no state file can go stale. Every run sweeps first.
  - Once creation was asked for, every way out deletes the machine, also when the creation's answer was lost. Deletion is tried five times and ignores the abort that may have caused it; a failure is printed with the machine's name.
  - Status answers may fail four times in a row before a wait gives up. A refused token ends it at once.
  - Local ssh and git get PATH, HOME, locale and TMPDIR only. The token stays in burst's process.
- **Depends on**: proc (boundedExec for git and ssh-keygen, spawnGroup and killGroup for ssh, exitCodeOf), base (Clock, Random, sleep, FetchLike), result; contract-kit for `./testing`. **Injected seams**: MachineProvider, clock, Random, Exec, spawn, the remote command (ssh), env, the abort signal and burst's own lines. **Conformance kit**: providerContract runs on the fake in the repository and can run on a real provider with an account. takeSnapshot is tested with real git through to the restored checkout; runBurst runs real scripts through a local shell in place of ssh, with every way out checked for a deleted machine; the Ubicloud client is tested on recorded answer shapes.
- **Status**: built and unpublished.
- **Not included**: a queue or automatic overflow (every run costs money, so each is started on purpose), warm machines, bringing files back, macOS.

### k3s-publish

- **What it is**: k3s-publish is the reusable workflow that publishes an app to the k3s server. It lives in the platform repository, not in keel. It builds images by source commit and pins every image by digest in the kustomize overlay. It renders the app's secrets and database roles, validates the full render against the cluster's Kubernetes version and the operators' CRD schemas, pushes the manifests as an OCI artifact and moves the channel tag that Flux follows. There is no keel-deploy CLI.
- **Public surface**:
```yaml
# <owner>/<platform-repo>/.github/workflows/k3s-publish.yml@<sha>   (on: workflow_call)
inputs:
  images:   { required: true }  # JSON [{name, file, target?, context?, build-args?}]
  overlay:  { required: true }  # kustomize overlay path
  channel: ""; artifact: ""; source-ref: ""; tags: "sha"; extra-tags: ""; cache: "registry"
  registry-mirror: true; load-restrictor: "LoadRestrictionsRootOnly"; runs-on: '"ubuntu-24.04"'
  secret-manifest: ""   # path to JSON from `keel-env manifest` (env's SecretManifest)
  secret-name:     ""   # target name and key under the namespace, defaults to the repository name
  secret-store:    ""   # namespaced SecretStore the ExternalSecret reads from
  roles-manifest:  ""   # path to JSON written by pg-kit rolesManifest(RoleSpec[])
  cnpg-cluster:    ""   # Cluster whose spec.managed.roles receives the roles
outputs: { artifact-ref, digests }
# naming: S = source sha, M = manifests sha; images ghcr.io/<owner>/<name>:sha-<S>;
#   artifact tag sha-<S12>[-<M12>]-<channel|none>; flux push --revision "<ref>@sha1:<S>"
# jobs (no job-level if:): images (matrix, push by digest) -> manifests:
#   render: SecretManifest -> ExternalSecret YAML; RoleSpec[] -> CNPG managed.roles patch (both validated with
#     the owning packages' schemas, at the pinned versions) -> kustomize edit set image per digest ->
#   build; fail on any 'unset'; fail unless every built image is pinned ->
#   kubeconform -strict -kubernetes-version <from K3S_VERSION> -schema-location <pinned CRD schemas> ->
#   flux push artifact; flux tag <channel>; step summary
# caller contract: push-only workflow; permissions {contents: read, packages: write};
#   per-ref concurrency, no cancel-in-progress; a squash merge queue requires node-gate 'gate'
```
- **Depends on**: ci-workflows (the caller contract), the env SecretManifest JSON, the pg-kit rolesManifest JSON, and, in the platform repository, the pinned tool versions (K3S_VERSION, KUSTOMIZE_VERSION and KUBECONFORM_VERSION), the CRD schemas generated from the pinned External Secrets, CNPG and cert-manager versions, and each app's deploy settings. **Injected seams**: the caller's images, overlay, channel, source-ref, tag mode, cache backend, runner and the two manifests. **Conformance kit**: a fixture app in the platform repository with two images, an overlay that references a parent directory, a SecretManifest and a RoleSpec list. It publishes to a throwaway artifact with no channel and a different source-ref whenever the workflow changes, so the naming, render, pin-count, load-restrictor and CRD validation paths all run for real.
- **Lineage**:
  - Designed new: SHA pins, `sha-<commit>` tags, the registry cache, a guard against an unset image and a digest count. The image owner is read from the repository and lowercased, kustomize edit sets the pins, and a matrix builds each image.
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
  - The root types and functions: Json, JsonObject, jsonEqual, stableStringify, Cancel, Clock, SystemClock, systemClock, every, Random, systemRandom, randomToken, randomInt, IdSource, systemIds, BackoffPolicy, backoffDelay, checkBackoffPolicy, retry, RetryDecision, KeyedLane, createKeyedLane, Limiter, createLimiter, LimiterFailures, LimiterFailure, sleep, withTimeout, TimeoutFailures, TimeoutFailure and AbortedFailure.
  - The shared rules in the root: isPlainName (drive's session and artifact names, `--pool` names, cli-pin), isSafeRelativePath (cli-pin, and `./tar`'s member paths), encodeBase64url and decodeBase64url (randomToken, push), escapeAttribute (lifecycle's build meta tag), jsonEqual (event-log, ui-contracts' kits) and stableStringify (file-store documents, agent-contract snapshots).
  - errorCode, the one way to read a thrown platform error's string code. Its users are file-lock, file-store, drive, env (`./node`), pg-kit, sqlite-kit, proc, cli-pin, push, http-guard (`./node`), pg-test, guards (the snapshot gate and the bin) and toolkit-check. guards' leak layer and consumer-check keep a local read: the leak layer imports nothing but Node's own modules, and consumer-check's bins run in repositories that may not install base.
  - The rate limiter: LimitRule, LimitTicket, RateLimiter, RateLimiterFailures, RateLimiterFailure, WHEN_FULL, memoryRateLimiter, waitForSlot, and rateLimiterContract under `./testing`. http-guard, auth and auth-pairing take a RateLimiter; outbound callers wait with waitForSlot.
  - The fetch and socket seams: FetchLike, WebSocketLike, WebSocketFactory, systemWebSocket, WS_STATE, EventSourceLike and EventSourceFactory.
  - `./pool` ResourcePool, used by browser sharedBrowser.
  - `./paths` keelPaths, KeelPaths, ownDir, keySegment, ensurePrivateDir, PathFailures, PathFailure, NOT_OWNED_REASONS, NotOwnedReason, PATH_ERRNOS, PathErrno and pathErrno. file-lock's `unusable` errno is PathErrno. Users include drive (`<config>/drive.json`, `<state>/drive/`), browser (`<state>/browser/`), cli-pin (`<cache>/cli-pin/`, `<state>/cli-pin/locks/`, keySegment for its lock names), proc (keySegment for leases and holders; ensurePrivateDir for the supervisor's socket folder) and test-gate (`<state>/test-gate/` for its locks, keySegment for the pool, `<cache>/test-gate/tmp` for the swept temp folder).
  - `./tar` readTar with its types and failures, and `./testing/tar` for fixture archives: cli-pin's install and release hashing and guards' `./tarball` read through readTar; cli-pin's and guards' tests build archives with `./testing/tar`.
  - The fakes fakeClock, seededRandom, sequentialIds, fakeFetch, eventSourceHub, webSocketHub and fakeRateLimiter. agent-conformance and ui-conformance re-export them.
  - lifecycle.every and jobs.startTicker are built on every. llm-client, structured-call, pg-kit's connectWithRetry and listener, log-stream's follower and pusher, client-health delivery, agent-sessions restarts and auth-pairing's device loop retry through retry; jobs cleanup and push's durable delivery persist their schedule and use backoffDelay directly, and check their policies at construction with checkBackoffPolicy.
- **guards**: Rule, Finding, LedgerRow (with `due` for ui-guard), runGuard, scanSources, TIMING_REASONS, ownerRule, ambientRule and leakRule. ownerRule is the generic pattern rule consumers use, for example for approval-gate's `as Approval` ban. compareSnapshot (with SnapshotFailures and SnapshotFailure) is used by pg-test, agent-conformance's snapshot gate, and the dev tests of theme and ui-contracts.
- **toolkit-check**: Layer, Platform, the KeelManifest field and `keel-map.json` (MapEntry, MapDependency).
- **file-lock**: LockHolder, LockHolderInfo, LockHolderInfoSchema, lockLabel, LABEL_URL_TEXT, Liveness, LockOptions, AcquireOptions, LockErrno, LockFailures, LockFailure, LockHandle, tryAcquire, acquire, ReleaseOptions, Released, releaseByToken, Probe, systemProbe, fileLockContract, describeFileLockConformance, probeContract, FakeProbe and fakeProbe. Users are file-store, event-log-file, cli-pin, proc (releaseByToken for recorded lock claims), browser and test-gate.
- **consumer-check**: `.keel/adoption.json` (AdoptionEntry), `.keel/check.json` and the gitignored `.keel/link-state.json`.
- **Names**:
  - Environment: `KEEL_LEAK_TERMS`, `KEEL_TEST_GATE`, `KEEL_SNAPSHOT_UPDATE`, and `KEEL_CONFIG_HOME`, `KEEL_STATE_HOME`, `KEEL_CACHE_HOME`.
  - Export condition: `keel-source`.
  - CI job: `gate`.
  - Deploy naming: `sha-<S>` images and `sha-<S12>[-<M12>]-<channel|none>` artifacts.

This domain imports the following.
- **log**: Logger, which file-lock and test-gate take as `logger?`.
- **proc**: spawnGroup and its `SpawnGroup` type, killGroup, exitCodeOf, and the Exec seam with boundedExec, used by test-gate.
- **env**: the SecretManifest JSON from `keel-env manifest`, used by k3s-publish.
- **pg-kit**: the rolesManifest(RoleSpec[]) JSON, used by k3s-publish.
- **pg-test**: `POSTGRES_TEST_IMAGE`, the pinned Postgres test image (name@sha256), which callers list under `pinnedImages` and pass as node-gate's `postgres-image`, and `PG_TEST_URL_ENV` (`KEEL_PG_TEST_URL`), the admin URL keel's `ci.yml` hands to the database tests.
- **Design domain**: the Changesets fixed group name for the UI family, declared through `keel.fixedGroup`.

## Measurements before choices are final

1. **TypeScript 7 library preset**: run tsc 7.0.2 over one lib.json package with isolatedDeclarations, rewriteRelativeImportExtensions and declarationMap, then `pnpm pack`. Check that `publishConfig.exports` replaced exports with no `keel-source` entry, and that dist runs on plain Node 22.18 and 26.14. If any flag is unsupported, lib.json drops it, and api-diff falls back to diffing emitted `.d.ts` without isolatedDeclarations.
2. **pnpm 11 link**: settled without a run. keel-link swaps `node_modules` entries itself and never runs `pnpm link`, so what `pnpm link` changes does not affect it; link-state stays the backstop.
3. **Lint and format presets**: time oxlint plus tsgolint type-aware rules on keel. Confirm the oxlint-neutral bans fire on `node:fs` and `document`. Biome 2 extends `@keel-kit/dev-config/biome.json` by package specifier when the preset carries `"root": false`; oxlint's JSON `extends` takes a path only, so consumers extend it through `node_modules`.
4. **file-lock progress evidence**: on APFS, on a container volume and on a network home directory, check that the holder file's mtime moves on heartbeat and is visible to a second process within 1 s. If mtime proves unreliable on any of them, the holder record gains a `heartbeatAt` field rewritten by rename.
   - Taken on two file systems, each with a progress lock taking 20 heartbeats (100 ms and 200 ms apart, in two runs) while a second process polled `holder.json`'s mtime:
     - APFS (the macOS data volume that holds the home folder): 20 of 20 beats moved the mtime to the clock's time of the beat, within 0 to 2 ms of the call. The second process saw every change within 0 to 1 ms.
     - A Docker named volume (btrfs inside the Docker VM), once from two containers sharing the volume and once from two processes in one container: 20 of 20 beats moved the mtime, within 0 to 3 ms of the call. The second process saw every change within 0 to 1 ms.
   - Also taken, on a macOS folder shared into a container (a host-to-VM shared file system): all 19 beats before release became visible within 110 ms, 17 of them within 18 ms. The watcher missed 3 values: for two the mount showed a later value instead, and the last was removed by release about 10 ms after it was written. A reader there sees the latest beat rather than each one. Staleness is judged from the latest beat only.
   - Outcome: the holder record keeps no `heartbeatAt` field.
   - Unmeasured: a network home directory, because none was available.
5. **test-gate**: run keel-test-gate from three worktrees and one separate clone of a repository at once, and record lock waits, workers and wall time against ungated runs. SIGKILL the wrapper and confirm the child keeps the lock until it exits. Restart a process with the same pid and a new instanceId and confirm it reclaims.
   - Taken on a 10-core macOS laptop (APFS, Node 26.9) while other work kept the one-minute load between 18 and 34. A scratch bare repository served one clone with three linked worktrees and a second, separate clone. Each checkout ran the same Vitest 5.1.2 suite of 24 files with four tests of fixed CPU work each (about 24 CPU-seconds), its config calling `useSweptTmp()` and spreading `gateDefaults()`. The four runs started together; times are from start to exit of each run, two rounds each.
   - Gated (`keel-test-gate -- vitest run`): the four runs took the lock one after another. Each used 5 workers (the half-cores floor, as the load counted the run before it) and ran for 3.9 to 4.2 s. Lock waits were 4.5, 8.8 and 13.1 s, then 4.8, 9.3 and 13.7 s. The runs finished at 4.9, 9.2, 13.5 and 17.9 s (span 18.0 s), then at 5.0, 9.6, 14.1 and 18.3 s (span 18.4 s). The lock passed from one gate to the next within the 250 ms poll.
   - Ungated with pickWorkers: 2 workers each (8 at once); all four finished together after 12.7 to 13.1 s and 12.7 to 12.9 s.
   - Ungated with Vitest's default (9 workers each, 36 at once): all four finished together after 12.4 to 12.7 s and 11.2 to 11.4 s. One run alone took 5.5 s with Vitest's default and 4.6 s gated.
   - Outcome: under this load the gate delivered the first result about 2.5 times sooner (5 s against 12 to 13 s) and the mean result at about the same time (11.4 and 11.8 s gated against 12.5 and 11.3 s with Vitest's default), at a longer span for all four (18 s against 11 to 13 s), because a lone gated run never uses more than cpus - 1 workers and here used 5. Ungated runs use at most 2 workers each here and never oversubscribe the machine the way Vitest's default does. The sizing stays as designed.
   - SIGKILL: a gate in one worktree ran a shell command that slept 6 s. The lock record named the gate's pid and the child's pid. The gate was SIGKILLed after 1.5 s; the child, now a child of init, kept running and finished normally. A gate started in a second worktree printed "waiting for pid <gate> (child <child>)" and took the lock 0.3 s after the child exited (4.3 s of waiting).
   - Restart: a process took the gate's lock for its checkout, then replaced its own image with `keel-test-gate` (`process.execve`), keeping its pid and getting a new instanceId without releasing the lock. The new gate reclaimed it at once (no wait), its command started 0.27 s after the first life's acquire, and the lock was released when the command exited.
   - A forwarded SIGINT or SIGTERM ended a gated Vitest run (gate exit 130 and 143) within 0.1 s, with no process left. GATE_GRACE_MS (5 s) is headroom, an estimate; TMP_MAX_AGE_MS (6 h) is an estimate as well, since Vitest 5.1.2 removes its own temp folder when a run closes and a run of plain `.js` tests killed with SIGKILL left nothing behind (a TypeScript suite killed mid-run was not tried).
   - Not measured: Linux, and a machine without other load.
6. **node-gate on nestfinder**: call node-gate from a nestfinder branch with five role URLs, `max_connections=200`, db-setup and squawk. Confirm that the ALTER SYSTEM restart works in a service container and that `test:db` passes as it does today.
   - Taken locally first with the pinned postgres:17 image on Docker 29.8.2 (macOS), running node-gate's Postgres step script against a container started the way the service is: `max_connections=200`, `shared_buffers = 64MB` and `work_mem=8MB` were applied by ALTER SYSTEM and a restart, and the server answered again within 1 s. A value carrying SQL reached Postgres as a literal and was refused as an invalid value. A restart moved the ephemeral host port twice in two runs (32768 to 32769, 32775 to 32776), so the step reads the port with `docker port` after the restart. The uv fixture against that container, squawk 2.75.0, shellcheck 0.12.0, the image smoke build and run, and actionlint 1.7.12 passed locally too.
   - Taken on GitHub Actions: a trial workflow on a nestfinder pull request called node-gate at a commit of this branch, beside the repository's own hand-written CI, on a third-party runner label from `vars.CI_RUNS_ON`. The gate started the digest-pinned pgvector service on a dynamic port, applied `max_connections=200` with the restart, exported five role URLs, ran `db:bootstrap` and `db:migrate`, then `check`, `build`, `guard:dist`, `db:generate:check` and `test:db`: all green, 2,528 and 957 tests. The three image smoke legs passed, builds and runs, each run under `--network=none`. pnpm came from `packageManager` through the setup action, and the called workflow saw its service id.
   - The gate failed in one step: shellcheck at its default severity reported warnings and info notes in scripts the repository only ever parsed with `bash -n` (no error-level finding). squawk 2.75.0 over the whole migration history reported 781 findings in 66 files, so the trial left it off.
   - What the gate could not express, and how it is closed: the database was fixed to `postgres` (`postgres-db`, `postgres-password`); only `pnpm run` lines could run, so a `node --test` file, a digest comparison, `docker compose config` and a script with arguments had no place (`$` lines); setup could not sit between two scripts (documented: setup lines go into `scripts` at their place); shellcheck had no severity or off switch (`shellcheck-severity`; rules to skip in `.shellcheckrc`); image runs took no docker run options and one run per entry, and each target rebuilt the shared stages (`docker-args`, `runs`, one leg per Dockerfile); one runner label served every job and the placeholder floor leg booted Postgres (`image-runs-on`, `light-runs-on`, no service on the placeholder); squawk linted the whole history with no config or exclusions (`squawk-scope: changed`, `squawk-config`, `squawk-exclude`); the rootless containment job with its own daemon, cleanup and artifact upload does not fit a gate (documented: a caller job beside the gate, both needed by the caller's aggregate); the digest was copied once more (documented: the adoption order through `.keel/check.json`); and 15 minutes was too short (documented: the consumer sets 60).
   - Still unmeasured: a second run with the new inputs (the database named `app`, `$` lines, shellcheck at `error`, the docker run options, the image runner, squawk on changed migrations); buildx's cache through the exported runtime on that runner; a floor leg with Postgres on GitHub's runners.
7. **k3s-publish end to end**: run it from nestfinder, then galley with a SecretManifest and RoleSpec list. Confirm the token can push, that kubeconform passes on the rendered ExternalSecret and CNPG roles, and that Flux picks up the tag. Record each app's push-to-Ready time against the time its current deploy takes.
8. **Registry**:
   - Publish a scratch package normally and as a `pr-N` snapshot with provenance.
   - Confirm that `trustPolicy: no-downgrade` installs both.
   - Confirm that pnpm 11.28.2 honours `minimumReleaseAgeExclude` for the scope, and record what npm does.
   - Confirm installs work without credentials in a Docker build and in a fresh plugin cache.
   - Taken with npm 11.19.1 against the public registry, for the release's provenance check: `npm view <pkg>@<v> dist.attestations.provenance --json` prints an object with `predicateType` and exits 0 for an attested version, prints nothing and exits 0 for a version without provenance, and prints an error object on stdout with exit 1 for a missing one. The check counts an attestation only on exit 0 with `predicateType` and no `error`.
   - Still open: pnpm 11's OIDC exchange in `changeset publish` and `pnpm publish`. If it fails, both release jobs publish each tarball with `npm publish <tgz> --provenance` instead.
9. **History leak scan**: run the leak scanner over the full keel history, commit messages included, before any visibility change.

## Decided: registry, visibility, license and npm scope

- keel publishes to public npm from this public MIT repository, under the scope `@keel-kit`, set once in `dev-config/keel.json`.
- It installs without credentials for plugins, Docker builds, other repositories and fresh machines, and gives `trustPolicy` real provenance to check. No vendoring tool is needed.
- The leak scan of packed tarballs, CHANGELOGs and commit messages is the hard release gate, because a leaked word cannot be fully unpublished after 72 hours.
- keel's release workflow (`ci-workflows`' `release.yml`) is built and starts by hand. Nothing publishes until the protected `release` environment, its GitHub App and the registry's trusted publishers exist; every built package waits on that.

## discovery

The guide and the installed `keel` command read one versioned reference. The neutral root exposes `reference` and `search(query)`. The CLI accepts `search`, `describe`, `dependencies`, `components`, `component`, `examples`, `adoption` and `docs`, each with optional `--json`. Try `keel search streaming chat with approvals` or `keel search passkey authentication`. See the [package README](../../packages/discovery/README.md) for arguments and return shapes.

The build uses toolkit-check to load the map, manifests and peer catalog. It follows public export barrels in TypeScript sources, extracts fenced examples from package READMEs and joins the ui-contracts catalogue to its specimens. Callback positions survive as placeholders. The schema version belongs to discovery, the catalogue format to ui-contracts and the package versions to the individual manifests. The generated module ships in dist. Node tests using keel-source generate the data in memory before any package needs to be built.

Only the adoption command consults the consuming project. It uses consumer-check's repository root and adoption schema. Installation and recorded decisions are separate facts, so a declined package can still be installed. Future designs show as planned even in a project with no adoption file.

The build checks package and component coverage, map edges, source targets, local README links, toolkit import references and specimen names. After build, `pnpm --filter @keel-kit/discovery check:reference` regenerates and checks for drift without rewriting the output. The same run keeps the package index in step: `llms.txt`, the README, the `keel:use` skill and the npm keywords are written from the `use` and `words` of each `keel-map.json` entry by `pnpm --filter @keel-kit/discovery write:guide`, and the check fails when one drifts. Search ranks whole words by how rare they are, ignores README mentions when it decides whether an entry fits, and returns nothing when no entry is about the question. Its contract holds questions in a newcomer's words and questions Keel has no answer for. Discovery defines no new injected seam.

## ux-coverage

The [UX coverage package](../../packages/ux-coverage/README.md) owns the catalogue and record schemas, current coverage, conflict detection and finding states. A journey is a goal. Each declared variant identifies its role, device and ordered screens. Its ID stays stable across builds. Retire a variant when that scope changes.

A reviewer's evidence travels in an immutable versioned record file. The Node adapter uses base IDs and clock, file-store's create-only writer and a content digest. Readers validate links within a variant, reject cycles and retain every observation. Parallel branches converge by collecting files. Explicit replacement links identify current records. Disagreement requires review, even when timestamps differ. A finding has its own chain of rechecks independent of journey coverage.

A project may opt into comparison work by declaring mappings in `comparisons.json`. Each reference has an independent ordinary catalogue. A mapping selects product and reference variants for an area, journey or interaction. More specific mappings can override individual dimensions. Only selected active reference paths count toward reference coverage. The neutral comparison projection validates dated evidence on each side, keeps assessments separate from design decisions and retains their history. Only verified direct evidence in comparable conditions supports a comparative verdict. An explicit recheck links a decision to a fresh assessment. Changes to either side or a configured observation lifetime can trigger a revisit.

The same projection supplies peer totals, task outcomes, access limits and the offline dashboard. Templates expand before scope validation. Display labels never change record identity. Separate evidence and decision filters preserve simultaneous gaps, disputes and changes. Batch intake stages ordinary actions against the same validation rules before creating files. Deterministic IDs let the coordinator resume an interrupted import. Local evidence checks and embedding selected images are explicit options.

The neutral projection feeds both the command and a read-only loopback dashboard built with the web renderer. File or directory watches select variants for a change record. Projects retain control over reviewer assignment, runtime access, comparisons, raw evidence, issue tracking and acceptance. The tool has no central service or embedded journey runner. The [guidance skill](../../plugins/keel/skills/ux-coverage/SKILL.md) describes the operator workflow.
