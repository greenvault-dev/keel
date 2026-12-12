# Realtime and data

This domain provides the sequenced log that every live feature is built on, the transports that carry it to clients, and the storage runtime underneath: Postgres, SQLite, plain files, cron and background jobs. There is one log contract. Each scope has dense seqs and an epoch. A write is an append, an upsert, an extend or a remove. Reads return collapsed snapshots, and deltas exist only in live frames. One pure reader owns the client rules. Storage sits behind small seams, and each seam has a contract-kit conformance suite. Expected failures are `Result` values, and the log, clock and time come from `base`. Table, channel, setting and prefix names are always passed in by the app.

Code blocks leave out the npm scope. It is configured once in dev-config.

## Packages

| Package | Layer | Wave | Purpose |
|---|---|---|---|
| cron | foundation | 2 | Pure five-field cron in an explicit IANA zone: parse, next run, latest slot in a lookback, slots in a range, slot keys. |
| event-log | core | 3 | Sequenced per-scope log contract, hub, reader rules, createSink, event-type registry, and ./feed with LogRow, LogFeed and changesToRows. |
| pg-kit | adapter | 3 | Postgres runtime: guarded pools, retrying connect, RLS scoping, runtime-role check, migrations under an advisory lock, listen, Queryable, rolesManifest. |
| file-store | adapter | 3 | Atomic file replacement behind an fs seam, and schema-validated versioned JSON documents for apps without a database. |
| sqlite-kit | adapter | 3 | node:sqlite with WAL pragmas, user_version migrations and a write gate for single-process apps. |
| jobs | core | 3 | Storage-neutral background work: cron-slot ticker on base.every with liveness beat, pure due-slot computation, and the leased-run runner behind LeaseStore. |
| log-stream | adapter | 4 | Wire, serve loop and cross-process ingest for event-log, plus ./client follow() and createLogFeed. |
| event-log-postgres | adapter | 4 | event-log store and wakeups on Postgres, with writeInTx joining the caller's transaction. |
| pg-test | tooling | 4 | Real-Postgres vitest harness with a pinned image, migrated templates and a catalog snapshot gate. |
| jobs-postgres | adapter | 8 | pg-boss as the transactional outbox, with the scope stamped from the caller's transaction. |
| event-log-file | adapter | 8 | event-log store on append-only NDJSON plus an atomic head file, for single-process apps without a database. |
| event-log-sqlite | adapter | 9 | event-log store on node:sqlite with the Postgres adapter's columns, for single-process SQLite services. |

### cron

- **What it is**: Pure five-field cron with typed parse failures. It computes the next run, the latest slot within a lookback, the slots in a range, and slot keys, always in an explicit IANA zone. DST rules: a wall-clock minute that does not exist is skipped, and an ambiguous minute fires once, at its first occurrence. Times are epoch milliseconds. The package is platform neutral and uses only `Intl`.
- **Public surface**:
```ts
import type { Result, Failures, FailureOf } from "result";
export const CronFailures: Failures<{ field_count: { field?: number }; syntax: { field?: number }; out_of_range: { field?: number };
  bad_step: { field?: number }; unsupported: { field?: number }; bad_zone: { field?: number } }>;   // field: exact-optional, 0-based
                                                         // bad_zone is made by callers that check a zone (jobs' dueSlots)
export type CronFailure = FailureOf<typeof CronFailures>;
export interface CronSpec { readonly source: string; readonly fields: readonly [ReadonlySet<number>, ReadonlySet<number>,
  ReadonlySet<number>, ReadonlySet<number>, ReadonlySet<number>]; readonly domRestricted: boolean; readonly dowRestricted: boolean }
export function parseCron(expr: string): Result<CronSpec, CronFailure>;
export function isTimeZone(zone: string): boolean;                                        // fixed offsets such as "+01:00" are refused
export function nextAfter(spec: CronSpec, afterMs: number, zone: string): number | null;   // strictly after; null past an 8-year horizon
export function latestSlot(spec: CronSpec, nowMs: number, o: { lookbackMs: number; zone: string }): number | null;  // in [now - lookback, now]
export function slotsBetween(spec: CronSpec, fromMs: number, toMs: number, o: { zone: string; limit: number }): number[];  // (from, to]
export function slotKey(name: string, slotMs: number): string;                            // "<name>@<ISO-8601 UTC>"
```
  A day field is restricted when it is anything but a bare `*`. `unsupported` is reserved for the named features the package chose not to support (@ shortcuts, month and day names, L/W/#, `?`) and for a reversed range such as `5-1`; any other unreadable item, a token that is not a plain decimal number included, is `syntax`. Times are supported within ±(8.64e15 ms − 2,931 days), the Date range less room for the 8-year search, and every slot returned lies inside it; a lookback reaching before the range stops at its start. A zone that `isTimeZone` refuses, a time that is not finite or lies outside the range, a negative lookback or a fractional limit is a bug and throws `InvariantError`.
- **Depends on**: result (zod as a peer).
- **Injected seams**: none. The zone is always passed in. With no seam there is no `./testing` subpath.
- **Conformance kit**: table tests: steps, ranges, lists, either-day matching, Feb 29, DST cases in two zones, every failure kind, agreement between both source copies in UTC, both ends of the supported range, and a property test that nextAfter(latestSlot(t)) > t. A reference test reads offset changes minute by minute in zones 12-14 hours from UTC, across skipped days and across a clock set back over midnight.
- **Lineage**:
  - mobile-code `core/src/run/cron.ts`: keeps the closed syntax, null instead of a wrong time, and the 8-year horizon. Fixes the fixed UTC offset that was wrong across DST.
  - nestfinder `packages/data/src/cron.ts`, `schedules.ts`: keeps latestSlot with a lookback and '5/10' meaning from 5 to the end. Fixes a UTC-only second copy of the parser. Changes the window from one starting at `now` floored to the minute to exactly `[now - lookback, now]`; nestfinder's switch adds one minute to its lookback to keep its tolerance.
- **Not included**: seconds, names, @macros and L/W/#, because no schedule in any repository uses them. No cron daemon and no clock: a ticker fires slots, jobs' ticker or the caller's own loop over base's `every`.

### event-log

- **What it is**: The log contract, its in-process hub, its sink, the event-type registry and the client reader rules. Writes take a dense seq per scope. Keyed entries carry `rev` (the number of landed writes to the key) and `pos` (the seq of the key's first landing, which never moves). `extend` appends text to one field of a keyed value and produces a live-only delta change. The root, `./reader` and `./feed` are neutral. It uses no Node and no DOM. Times (`Entry.at`, `Change.at`, prune's `at`) are epoch-ms numbers, so `LogRow.at` needs no conversion.
- **Public surface**:
```ts
// . (neutral)
export interface TypedBody { type: string }
export interface Cursor { epoch: string; seq: number }   // epoch [a-z2-7]{1,26}; text "<epoch>.<seq>", parsed at the last "."
export function formatCursor(c: Cursor): string; export function parseCursor(s: string): Cursor | undefined;
export interface Entry<B = TypedBody> { seq: number; pos: number; at: number; v: number; body: B; key?: string; rev?: number; field?: string }
export type Write<B = TypedBody> = { op: "append"; body: B } | { op: "upsert"; key: string; body: B }   // equal body => no-op, no seq
  | { op: "extend"; key: string; field: string; body: B } | { op: "remove"; key: string };            // absent key => no-op
export type Change<B = TypedBody> = { kind: "entry"; entry: Entry<B> }
  | { kind: "delta"; key: string; seq: number; at: number; v: number; rev: number; field: string; body: B }; // live only
export interface Head { epoch: string; seq: number; floor: number; size: number; gone: boolean }
export type WriteOutcome<B = TypedBody> = { status: "landed"; from: number; seqs: (number | null)[]; head: Head; changes: Change<B>[] }
  | { status: "duplicate"; head: Head } | { status: "scope_gone" };
export interface WriteOptions { producer?: { id: string; batch: number } }   // batch <= last landed => duplicate, no seq
export interface Page<B> { entries: Entry<B>[]; head: Head; more: boolean }   // one snapshot
export interface LogReader<B = TypedBody> { read(scope: string, after: number, o: { limit: number; maxBytes: number }): Promise<Page<B>>;
  window(scope: string, o: { beforePos?: number; limit: number; maxBytes: number }): Promise<Page<B>>; head(scope: string): Promise<Head> }
export interface LogWriter<B = TypedBody> { write(scope: string, w: readonly Write<B>[], o?: WriteOptions): Promise<WriteOutcome<B>>;
  writeWith(scope: string, plan: (get: (key: string) => Promise<Entry<B> | undefined>) => Promise<readonly Write<B>[]>, o?: WriteOptions): Promise<WriteOutcome<B>>;
  prune(scope: string, before: { at?: number; seq?: number }): Promise<{ removed: number; floor: number }>;
  resetScope(scope: string): Promise<Head>; dropScope(scope: string): Promise<void> }
export interface LogStore<B = TypedBody> extends LogReader<B>, LogWriter<B> {}
export interface StoreConfig<B> { clock: Pick<Clock, "now">; versionOf(body: B): number; newEpoch?(): string }
export interface Wakeups { start(onWake: (scope: string, seq: number) => void, onReconnect: () => void): Promise<void>; stop(): Promise<void> }
export interface Frame<B = TypedBody> { epoch: string; from: number; head: number; changes: Change<B>[] }   // covers (from, head]
export interface EventLog<B = TypedBody> extends LogReader<B> { announce(scope: string, o: WriteOutcome<B>): void; publish(scope: string, body: B): void;
  subscribe(scope: string, h: { frame(f: Frame<B>): void | Promise<void>; ephemeral?(b: B): void; closed?(r: "dropped" | "gone" | "reset"): void }): Cancel & { ready: Promise<Head> };
  onSubscribers(fn: (scope: string, count: number) => void): Cancel; start(): Promise<void>; stop(): Promise<void> }
export function createEventLog<B>(o: { reader: LogReader<B>; writer?: LogWriter<B>; wakeups?: Wakeups; clock: Clock; maxQueued: number;
  readPage: { limit: number; maxBytes: number }; logger?: Logger }): EventLog<B>;
export type SinkOp<B> = Write<B> | { op: "publish"; body: B };
export interface Sink<B extends TypedBody = TypedBody> { readonly scope: string; write(bodies: readonly B[], o?: WriteOptions): Promise<WriteOutcome<B>>;
  prepare(): Promise<void>; announce(o: WriteOutcome<B>): void; beforeWrite(hook: () => Promise<void>): Cancel }
export function createSink<B extends TypedBody>(log: EventLog<TypedBody>, scope: string, o?: { route?(b: B): readonly SinkOp<B>[] }): Sink<B>;
export const RESERVED_PREFIXES: readonly ["log.", "ask.", "proposal.", "ui."];
export const StoredBodyFailures: Failures<{ unknown_type: { type: string }; unknown_version: { v: number }; invalid: {} }> =
  defineFailures({ unknown_type: z.object({ type: z.string() }), unknown_version: z.object({ v: z.number() }), invalid: z.object({}) });
export type StoredBodyFailure = FailureOf<typeof StoredBodyFailures>;
export type Body<T extends Record<string, z.ZodType>> = { [K in keyof T]: z.infer<T[K]> }[keyof T];
export interface EventTypeRegistry<T extends Record<string, z.ZodType> = Record<string, z.ZodType>> {
  readonly prefix: string; readonly version: number; readonly types: T;
  parseStoredBody(body: unknown, v: number): Result<Body<T>, StoredBodyFailure> }    // reads older v through upgrade
export function defineEventTypes<T extends Record<string, z.ZodType>>(o: { prefix: string; version: number; types: T;   // full type name -> schema
  upgrade?: Record<number, (body: Json) => Json> }): EventTypeRegistry<T>;
export function composeVersionOf(...r: EventTypeRegistry[]): (body: TypedBody) => number; // throws InvariantError on any overlap
// ./reader   createReader(from: Cursor | null): ReaderState;  step(s, i: ReaderInput<B>): { state; deliver: Change<B>[]; resubscribe?: true; resetConsumer?: true }
// ./feed     LogRow<B = Json> = { seq; at; v; body: B };  LogFeed<B> { subscribe(h: { onRows(r: LogRow<B>[]): void; onReset(): void;
//              onPhase(p: "replaying" | "live" | "offline"): void }): Cancel };  changesToRows<B>(c: readonly Change<B>[]): LogRow<B>[]
// ./testing  logReaderContract, logStoreContract, hubContract, SEED_SCENARIOS; describeLogReaderConformance(make, api), describeLogStoreConformance, describeHubConformance
//            LogFeedHarness<B> = { feed: LogFeed<B>; push(rows: LogRow<B>[]): Promise<void>; reset(): Promise<void>; phase(p: "replaying" | "live" | "offline"): Promise<void> }
//            logFeedContract: Contract<LogFeedHarness<Json>>;  describeLogFeedConformance(make, api)
// ./testing/log-store  memoryLogStore(cfg: StoreConfig<B>): LogStore<B>   (test and dev only; new epoch per instance)
// ./testing/log-feed   memoryLogFeed<B>(): LogFeed<B> & { push(rows: LogRow<B>[]): void; reset(): void; phase(p: "replaying" | "live" | "offline"): void }
```
- **Rules the surface implies**:
  - Each write that lands takes the next seq, and a no-op takes none. A batch is atomic, so a key written twice in one batch lands only its last version.
  - `v` is the version of the registry that owns the body's type. The store gets it from `versionOf`, which is `composeVersionOf(...)` of every registry the app uses. event-log's own `log.` registry (the tombstone `log.removed`) is always included. agent-contract registers the agent types first, with prefix `''` (bare names without a dot). A prefix other than `''` ends in `.`. `defineEventTypes` refuses `log.`. Bodies are read back through the owning registry's `parseStoredBody(body, v)`, the only stored-body parser, which keeps reading older versions through `upgrade` and returns `unknown_type`, `unknown_version` or `invalid` as a StoredBodyFailure. Writing an unregistered type or a `log.` type is a bug and throws InvariantError.
  - Every writer to a scope goes through `createSink(log, scope, { route })`, including the ingest handler and transactional writers. Sinks of different body types share one `EventLog<TypedBody>`. `route` maps a body to write ops, or to `publish`, which is ephemeral: it gets no seq and stays in this process. A sink's `beforeWrite` hook runs before any write to the same scope that another sink starts, and never before its own sink's writes. Transactional writers call `prepare()` before `writeInTx` and `announce(outcome)` after commit.
  - `announce` and local writes first re-read `(hubCursor, from]` when the hub is behind, so no subscriber ever sees a frame start past its previous head. A notification is only a hint, and each wake re-reads from the hub's cursor for that scope.
  - `step()` is the only implementation of the client rules. A replay is a snapshot and is never gap-checked, and the cursor becomes caughtUp's head. While replaying, a live frame that starts past the cursor is discarded. Once live, such a frame means a frame was lost, and the reader resubscribes once. A frame from another epoch is dropped. A delta with `rev <= held` is dropped, and `rev > held + 1` is a gap. A full extend value that follows delivered deltas yields only the unseen suffix. A value that is not a prefix extension asks for `resetConsumer`. A tombstone clears the key's state.
  - `changesToRows` maps delivered changes to rows. An entry becomes `{seq, at, v, body}`. A delta becomes an append-shaped body carrying the unseen text, with the seq that step() delivered.
  - `memoryLogFeed` in ./testing/log-feed is the only LogFeed fake.
- **Depends on**: base, result, log; zod as a peer; contract-kit for ./testing only.
- **Injected seams**: LogReader and LogWriter (storage), Wakeups (cross-process hints), LogFeed (the client row feed), StoreConfig.versionOf, newEpoch, Clock, and `logger?: Logger`. The package's `keel.seams` includes 'log-feed'.
- **Conformance kit**:
  - `logReaderContract` drives each SEED_SCENARIOS case (append, supersede, extend, remove, noop, prune, reset, drop, oversized, producer_retry) through the implementation's own write path. It checks that reads are collapsed and in seq order, return at least one entry even when that entry exceeds maxBytes, keep pos stable and rev rising, page windows backwards by pos without tombstones in one snapshot, and report floor, epoch and gone correctly.
  - `logStoreContract` adds the writer rules: dense seqs, no-ops take no seq, extend concatenation, last-in-batch, producer duplicates, scope_gone after a drop, per-scope serialization on a barrier with no blocking across scopes, writeWith sees the committed value, and reserved types throw.
  - `hubContract` runs on base's fake clock. It covers ready-then-read losing nothing, single fan-out with extend as a delta, announce after a racing remote write, no-op wakes, dropping a slow subscriber at maxQueued, re-reading on reconnect, onSubscribers counts, publish ordering after an awaited write, a beforeWrite hook flushing before another sink's write, and the hook not running before its own sink's write.
  - `logFeedContract` runs over a `LogFeedHarness`:
    - rows arrive in seq order;
    - each row arrives once;
    - onReset is delivered before the rows that follow it;
    - onPhase reports replaying, then live;
    - Cancel stops delivery;
    - a second subscriber gets the same rows.
  - step() has table tests, and the registry has overlap, version-upgrade and parseStoredBody failure-kind tests.
- **Lineage**:
  - mobile-code `transcript-store/src/session-model-store.ts`, `server/src/transcripts/session-model-service.ts`, `web/src/store/session-model/projection.ts:1-42,285-357`, `shared/src/session-model.ts:1065-1080`: keeps no-op-takes-no-seq, collapsed replay, the patch arm as a separate change, rev placement, first-landing position, the replaying discard, one oversized entry per page, and subscriber nudges. Fixes rules that were bound to sessions and lived in a web store by turning them into a generic contract with one pure reader.
  - nestfinder `packages/db/src/events.ts`, `apps/api/src/routes/agent.ts:185-199`: keeps a per-account seq in commit order and a snapshot read of head plus content. That read is served by window() and readHead.
  - timetracking `src/app/agent/session.ts:39-190`: keeps one replayable stream per thread and in-flight text replayed after a reload. Fixes truncation without a floor, a seq without an epoch, and revival after forget, which becomes dropScope.
- **Not included**:
  - Optimistic expected-revision upserts, because every producer writes from one serialized lane and writeWith covers merges.
  - Ephemerals across API replicas, because no consumer runs more than one replica and ingest covers producers in other processes.
  - Server-side reducers.
  - Resetting several scopes in one call, because a loop over resetScope does the same.
  - The memory store and the memory feed in the root, because they are fakes.

### pg-kit

- **What it is**: The Postgres runtime. It provides guarded pools, connect with retry, transaction-local settings for row-level security, a typed runtime-role check, advisory locks, the one LISTEN implementation, ORM adapters to `Queryable`, a locked migration runner with pluggable appliers, tenant schema planes migrated on open, and role and grant bootstrap with `rolesManifest`. Every subpath is node.
- **Public surface**:
```ts
export interface Queryable { query<R = Record<string, unknown>>(text: string, params?: unknown[]): Promise<{ rows: R[]; rowCount: number | null }> }
export interface PoolOptions { url: string; applicationName: string; max: number; connectionTimeoutMs?: number; idleTimeoutMs?: number;
  statementTimeoutMs?: number; searchPath?: readonly string[]; logger?: Logger }       // idle errors are logged, never crash
export function createPool(o: PoolOptions): pg.Pool;
export function guardPool<P extends { on(e: "error", fn: (e: Error) => void): unknown }>(pool: P, logger?: Logger): P;
export const ConnectFailures: Failures<{ timeout: { attempts: number } }>;
export type ConnectFailure = FailureOf<typeof ConnectFailures>;
export function connectWithRetry(url: string, o: { timeoutMs: number; clock: Clock; random: Random; backoff: BackoffPolicy }): Promise<Result<pg.Client, ConnectFailure>>;
export type ScopeSettings = Readonly<Record<string, string>>;        // RLS settings only
export function settingsStatement(s: ScopeSettings): { text: string; values: string[] };   // set_config(k, v, true); empty value is a bug
export function withSettings<T>(pool: pg.Pool, s: ScopeSettings, fn: (tx: pg.PoolClient) => Promise<T>, o?: { snapshot?: true; serializable?: { retries: number } }): Promise<T>;
export function currentSetting(q: Queryable, name: string): Promise<string | undefined>;
export function xactLock(tx: Queryable, key: bigint): Promise<void>; export function lockKeyFor(namespace: string): bigint;
export const ROLE_PROBLEMS: readonly ["wrong_user", "superuser", "bypasses_rls", "owns_relations", "member_of_owner"];
export const RoleFailures: Failures<{ role_invalid: { problems: { kind: RoleProblem; detail: string }[] } }>;
export type RoleFailure = FailureOf<typeof RoleFailures>;
export function checkRuntimeRole(q: Queryable, o: { expected: string; ownerRole: string }): Promise<Result<void, RoleFailure>>;
// ./orm     fromDrizzle(tx, sqlTag): Queryable;  fromKysely(db): Queryable
// ./listen  interface Listener { listen(channel, fn: (payload: string) => void): Cancel; onReconnect(fn): Cancel; start(); stop() }
//           createListener(o: { directUrl; applicationName; backoff: BackoffPolicy; clock: Clock; random: Random; logger?: Logger }): Listener
// ./migrate
export interface Migration { id: string; sql: string; transactional: boolean; checksum: string }  // "-- migrate: no-transaction"
export function sqlDir(dir: URL): Migration[];
export interface Applier { name: string; pending(c: Queryable): Promise<string[]>; apply(c: pg.ClientBase, o: { lockTimeout: string; statementTimeout: string }): Promise<string[]> }
export function ledgerApplier(o: { migrations: readonly Migration[]; ledger: string }): Applier;   // DDL + ledger row in one tx
export function callbackApplier(o: { name: string; pending: Applier["pending"]; apply(c: pg.ClientBase): Promise<string[]> }): Applier;
export type MigrateResult = { status: "applied"; ids: string[] } | { status: "current" } | { status: "lock_wait_exceeded" }
  | { status: "failed"; applier: string; id?: string; error: string; invalidIndexes: string[] } | { status: "drift"; ids: string[] };
export function runMigrations(o: { connection: { directUrl: string } | { client: pg.ClientBase }; lockKey: bigint; appliers: readonly Applier[];
  lockWaitMs: number; lockTimeout: string; statementTimeout: string; clock: Clock; logger?: Logger }): Promise<MigrateResult>;
export function waitForMigrations(o: { q: Queryable; appliers: readonly Applier[]; timeoutMs: number; clock: Clock }): Promise<Result<void, PendingFailure>>;
// ./plane   schemaNameFor(prefix, id): string;  ensureSchema(q, schema): Promise<void>;  openPlane(o: { admin; schema; appliers(schema); lockWaitMs; lockTimeout; statementTimeout; clock }): Promise<MigrateResult>
// ./roles
export interface RoleSpec { name: string; login: boolean; password?: () => Promise<string>; secretName?: string; bypassRls?: boolean; memberOf?: readonly string[]; connectionLimit?: number }
export interface GrantSpec { role: string; schema: string; tables?: "select" | "rw" | "all"; sequences?: boolean; functions?: boolean; defaultsFrom?: string }
export function ensureRoles(admin: Queryable, roles: readonly RoleSpec[]): Promise<{ created: string[]; altered: string[] }>;
export function applyGrants(owner: Queryable, grants: readonly GrantSpec[]): Promise<void>;
export const rolesManifestSchema: z.ZodType<RolesManifest>;           // no passwords; secretName only
export function rolesManifest(roles: readonly RoleSpec[]): RolesManifest;
```
- **Rules**:
  - Migrations run on a dedicated connection under a session advisory lock, or on a given client that is never a transaction pooler. Each migration runs under lock_timeout and statement_timeout with a checksummed ledger. A checksum change is drift.
  - Planes run `ensureSchema` (where 23505 or 42P06 count as success) and then migrate under `lockKeyFor(schema)`.
  - `MigrateResult` keeps its status union because the status is domain data.
  - `connectWithRetry` runs each connect through base `retry` under `backoff`; `timeoutMs` bounds each connect, and `ConnectFailures.timeout.attempts` counts every connect made, the first included. The listener reconnects through base `retry` in the same way.
  - Production roles come from one RoleSpec list. The app's build writes `rolesManifest` as JSON, and the k3s publish workflow renders it to CloudNativePG managed.roles. `secretName` names the password secret so the manifest never carries a password. `ensureRoles` creates the same roles in tests and on other hosts.
  - Queryable, ScopeSettings and lockKeyFor live only in the root, and Migration and Applier only in ./migrate. There are no cross-subpath re-exports.
- **Depends on**: base, result, log; pg 8.x as a peer; drizzle-orm and kysely as optional peers for ./orm only.
- **Injected seams**: pg.Pool and pg.Client, Applier, `appliers(schema)` for planes, Clock, Random, and `logger?: Logger`.
- **Conformance kit**:
  - The real-Postgres cases run from pg-test's suite, so pg-kit has no dev dependency on pg-test, which keeps the graph acyclic (pg-test depends on pg-kit). They cover:
    - settings scoping without leaks across pooled connections;
    - snapshot read-only and serializable retry on 40001;
    - guardPool surviving pg_terminate_backend;
    - each role problem;
    - two runners on a barrier giving one 'applied' and one 'current';
    - lock_timeout, the INVALID index report, drift, and callbackApplier under the same lock;
    - ten concurrent openPlane calls giving one apply;
    - stable schemaNameFor truncation;
    - searchPath resolution;
    - ORM adapters rolling back with their transaction;
    - the listener re-LISTENing every channel after a backend kill;
    - idempotent ensureRoles.
  - A manifest test checks that the output parses with rolesManifestSchema and carries no password.
- **Lineage**:
  - mobile-code `db/src/index.ts`, `db/src/pool-errors.ts`, `db/src/plane.ts`: keeps atomic DDL plus ledger rows, destroying poisoned connections, schema-per-account planes with a pinned search_path, and the CREATE SCHEMA race treated as success. Fixes an optional lock taken on a pooled client, an interpolated migration name, and missing timeouts, checksums and no-transaction support.
  - nestfinder `packages/db/src/scope.ts`, `migrate.ts`, `jobs.ts:62-82`, `apps/api/src/boot.ts:32`: keeps settings helpers, several ledgers under one runner, and reading the scope from the transaction. Fixes three weaker role checks and an unguarded pool.
- **Not included**:
  - A query builder or row codegen, because Kysely and kanel need no wrapper.
  - Down migrations, because migrations are forward-only.
  - A transaction-pooler path for LISTEN or migrations.

### file-store

- **What it is**: Small-data storage for apps without a database. It provides atomic file replacement behind an injectable fs seam, and JSON documents stored as `{v, data}`. Documents are validated by zod, upgraded by stored version, serialized in-process on base's KeyedLane, compare-and-swapped across processes, and quarantined when corrupt. `./ndjson` provides crash-tolerant append-only line files. Every subpath is node. Other packages use it for secret files (0600 under 0700 directories) and for cli-pin's stage directory and quarantine.
- **Public surface**:
```ts
export interface AtomicFs { writeFile(p: string, d: string | Uint8Array, mode: number, fsync: boolean): Promise<void>; chmod(p: string, m: number): Promise<void>;
  rename(a: string, b: string): Promise<void>; unlink(p: string): Promise<void>; mkdir(d: string, m?: number): Promise<void>;
  stat(p: string): Promise<{ mtimeMs: number; size: number; ino: number } | undefined> }
export const nodeAtomicFs: AtomicFs;
export interface AtomicWriteOptions { mode?: number; fsync?: boolean; mkdir?: boolean; dirMode?: number; beforeRename?(): void | Promise<void> }
export const FileFailures: Failures<{ io: { step: "write" | "chmod" | "rename" | "mkdir"; code: string; path: string } }>;
export type FileFailure = FailureOf<typeof FileFailures>;
export function writeFileAtomic(path: string, data: string | Uint8Array, o?: AtomicWriteOptions, fs?: AtomicFs): Promise<Result<void, FileFailure>>;
export function writeFileAtomicSync(path: string, data: string | Uint8Array, o?: AtomicWriteOptions): Result<void, FileFailure>;
export function quarantine(path: string, clock: Pick<Clock, "now">, fs?: AtomicFs): Promise<string | null>;
export const DocFailures: Failures<{ corrupt: { quarantinedTo: string | null }; too_new: { stored: number; known: number };
  conflict: {}; io: { code: string } }>;
export type DocFailure = FailureOf<typeof DocFailures>;
export interface JsonDocument<T> {
  read(): Promise<Result<{ value: T; revision: string } | null, DocFailure>>;           // null = missing
  update(fn: (current: T | undefined) => T | undefined, o?: { retries: number }): Promise<Result<{ changed: boolean; value?: T; revision?: string }, DocFailure>>;
  replace(value: T): Promise<Result<{ changed: boolean; value?: T; revision?: string }, DocFailure>>;   // value and revision set iff changed
}
export function jsonDocument<T>(o: { path: string; schema: z.ZodType<T>; version: number; upgrade?: Readonly<Record<number, (old: Json) => Json>>;
  mode?: number; fsync?: boolean; crossProcess: "cas" | "single_process"; lane?: KeyedLane; fs?: AtomicFs; clock: Pick<Clock, "now"> }): JsonDocument<T>;
// ./ndjson
export function appendLines(path: string, values: readonly Json[], o: { fsync: boolean; mode?: number }): Promise<Result<{ end: number }, FileFailure>>;
export type LineEvent = { kind: "value"; value: Json; offset: number; end: number } | { kind: "malformed"; raw: string; offset: number } | { kind: "torn_tail"; offset: number };
export function readLines(path: string, o?: { from?: number }): AsyncIterable<LineEvent>;
export function truncateAt(path: string, offset: number): Promise<Result<void, FileFailure>>;
// ./testing        atomicFsContract, describeAtomicFsConformance(make, api)
// ./testing/atomic-fs  faultyFs(o: { failAt: "write" | "chmod" | "rename"; base?: AtomicFs }): AtomicFs
```
- **Depends on**: base, result; zod as a peer; contract-kit for ./testing only.
- **Injected seams**: AtomicFs (crash injection), KeyedLane, Clock.
- **Conformance kit**:
  - `atomicFsContract` runs on nodeAtomicFs. With faultyFs failing the write, chmod and rename steps in turn, each failure leaves the old file intact and no temp file behind, and the mode is never widened.
  - Document tests:
    - two processes racing with cas give one write and one `conflict`, and the retry succeeds;
    - an update that returns an equal value gives `changed: false` with no value or revision, and writes nothing;
    - an older v runs the upgrade chain;
    - a newer v gives too_new and the file is never overwritten;
    - corrupt JSON is quarantined once;
    - readLines reports torn tails and malformed lines;
    - append then truncateAt recovers.
- **Lineage**:
  - mobile-code `daemon/src/fs/atomic-json.ts`, `daemon/src/json.ts`, `pairing/token-store.ts`, `settings/machine-settings.ts`: keeps a same-directory wx temp file, the mode set before rename, file and directory fsync, beforeRename as CAS, quarantine and an injectable fs. Fixes 'prevents torn writes, not lost updates' with serialization, CAS, stored versions and typed reads.
  - timetracking `src/app/agent/threads.ts`: keeps one typed file per thread with serialized mutations. Fixes whole-file rewrites on every append, which become ./ndjson.
- **Not included**: Windows rename semantics. A key-value or query layer, because apps that need one use SQLite or Postgres.

### sqlite-kit

- **What it is**: node:sqlite for single-process apps. It provides WAL and safety pragmas on open, migrations ledgered in `user_version`, an immediate-mode transaction helper, a write gate that freezes writes while reads continue, and a catalog snapshot that feeds guards' snapshot gate. auth's and auth-passkey's ./stores/sqlite and event-log-sqlite open and migrate through it. It is node only, and it declares the lowest Node version on which its suite passes without flags, found by the CI floor leg; if >=22.18.0 passes it keeps the default floor.
- **Public surface**:
```ts
import type { DatabaseSync } from "node:sqlite";
export interface OpenOptions { path: string; busyTimeoutMs: number; synchronous: "NORMAL" | "FULL"; foreignKeys: boolean; readOnly?: boolean }
export const SqliteFailures: Failures<{ unusable: { path: string; code: string }; too_new: { at: number; known: number };
  migration_failed: { id: number; error: string }; frozen: {} }>;
export type SqliteFailure = FailureOf<typeof SqliteFailures>;
export function openDatabase(o: OpenOptions, logger?: Logger): Result<DatabaseSync, SqliteFailure>;   // journal_mode=WAL always
export interface SqliteMigration { id: number; name: string; up: string | ((db: DatabaseSync) => void) }
export function migrate(db: DatabaseSync, ms: readonly SqliteMigration[]): Result<{ from: number; to: number }, SqliteFailure>; // from === to: current
export function transaction<T>(db: DatabaseSync, fn: () => T, mode?: "immediate" | "deferred"): T;
export interface WriteGate { readonly frozen: boolean; freeze(): { frozenAt: number }; thaw(): void; check(): Result<void, SqliteFailure> }
export function createWriteGate(db: DatabaseSync, clock: Pick<Clock, "now">): WriteGate;
export function catalogSnapshot(db: DatabaseSync): string;            // input to guards/snapshot compareSnapshot
// ./testing/database  memoryDatabase(ms: readonly SqliteMigration[]): DatabaseSync
```
  `migrate` returns a plain Result rather than a status union; auth's and auth-passkey's ./stores/sqlite consume it in that form.
- **Depends on**: base, result, log.
- **Injected seams**: path (a volume), Clock, and `logger?: Logger`.
- **Conformance kit**:
  - Migrating from 0 and from a middle version works.
  - A too_new database is never touched, and a failed migration rolls back its version bump.
  - WAL is on after open.
  - A frozen gate rejects writes, and thaw restores them.
  - The snapshot is stable.
  - busy_timeout prevents SQLITE_BUSY under a held write.
- **Lineage**:
  - Designed new.
- **Not included**:
  - Running Litestream or the freeze-and-restore rollout, which waits for a production SQLite consumer that needs it.
  - better-sqlite3.
  - Writers in more than one process.

### jobs

- **What it is**: Storage-neutral background work. `startTicker` fires cron slots on `base.every` and adds a liveness beat that runs only after a completed tick. `dueSlots` computes due slots and reports invalid schedules instead of throwing. `runLeases` claims, renews, settles and reaps leased runs behind the `LeaseStore` seam, and it keeps the retry policy in the runner. The package is neutral. General periodic work uses lifecycle.every, and the ticker exists only for cron slots; the lease runner is not a ticker and stays here.
- **Public surface**:
```ts
export interface Schedule { name: string; cron: string; zone: string; enabledAt: number }
export interface DueSlot { name: string; slot: number; key: string }                 // fire must be idempotent on key
export function dueSlots(s: readonly Schedule[], nowMs: number, o: { lookbackMs: number }): { due: DueSlot[]; invalid: { name: string; failure: CronFailure }[] };
export interface Ticker { stop(): Promise<void>; runNow(): Promise<{ fired: number }> }
export function startTicker(o: { everyMs: number; clock: Clock; tick(nowMs: number): Promise<number>; beat?(nowMs: number): Promise<void>; logger?: Logger }): Ticker;
export const LEASE_OUTCOMES: readonly ["completed", "failed", "stopped", "interrupted"];
export interface Leased<P = Json> { id: string; tenant?: string; attempt: number; cleanupAttempts: number; payload: P; leaseUntil: number }  // tenant: fairness tag
export interface LeaseStore<P = Json> {
  claim(worker: string, limit: number, leaseMs: number): Promise<Leased<P>[]>;                 // fairness and caps live inside
  renew(worker: string, ids: readonly string[], leaseMs: number): Promise<Map<string, { stopRequested: boolean }>>; // absent = lost
  settle(worker: string, id: string, outcome: LeaseOutcome, result?: Json): Promise<boolean>;
  reapExpired(limit: number): Promise<Leased<P>[]>; scheduleCleanup(id: string, nextAt: number | null): Promise<void>; // null = abandoned
}
export interface JobContext { signal: AbortSignal; stopRequested(): boolean; attempt: number }
export function runLeases<P>(o: { store: LeaseStore<P>; worker: string; leaseMs: number; renewEveryMs: number; pollMs: number; concurrency: number;
  clock: Clock; random: Random; wake?(fn: () => void): Cancel; handle(job: Leased<P>, ctx: JobContext): Promise<{ outcome: Exclude<LeaseOutcome, "interrupted">; result?: Json }>;
  onLost(job: Leased<P>): void; cleanupReaped(job: Leased<P>): Promise<boolean>; cleanupBackoff: BackoffPolicy; logger?: Logger }): { stop(graceMs: number): Promise<void>; readonly running: number };
// ./testing              leaseStoreContract, describeLeaseStoreConformance(make, api)
// ./testing/lease-store  memoryLeaseStore<P>(o: { clock: Clock }): LeaseStore<P> & { enqueue(p: P, tenant?: string): string; requestStop(id: string): void }
```
  Cleanup is a persisted schedule rather than an in-process wait, so it uses backoffDelay directly instead of base `retry`. After the n-th failed cleanup, the next is due `backoffDelay(cleanupBackoff, n, random)` later, and cleanup is abandoned when that returns null: `maxAttempts` counts every cleanup call, the first included.
- **Depends on**: base, cron, log; contract-kit for ./testing only.
- **Injected seams**: LeaseStore, tick and beat (the app's schedule source and idempotent insert), wake (a pg-kit listener channel or an in-process hint), Clock, Random, and `logger?: Logger`.
- **Conformance kit**:
  - `leaseStoreContract`:
    - 12 concurrent claimers on a barrier never share an id;
    - a claim increments attempt;
    - renew returns only rows still held and reports stopRequested;
    - a lapsed lease is reaped once, and the old worker's settle returns false;
    - scheduleCleanup hides a row until nextAt, and null abandons it.
  - Runner, ticker and dueSlots tests on base's fake clock:
    - a lost lease aborts the signal;
    - the grace period and the concurrency limit hold;
    - the cleanup schedule follows the backoff and stops once maxAttempts cleanup calls have been made;
    - a slow tick is skipped;
    - the beat runs only after success;
    - dueSlots handles enabledAt and lookback edges and reports invalid cron and zones.
- **Lineage**:
  - nestfinder `apps/worker/src/service.ts`, `packages/data/src/schedules.ts`: keeps idempotent slot rows, the lookback, enabledAt, and a beat separate from the tick. Fixes cron and slots mixed with routines, and the lack of an outlet for a bad stored cron.
- **Not included**:
  - A workflow engine.
  - Fairness policies in TypeScript, because they belong in a LeaseStore's claim SQL.
  - A reference Postgres lease table, until a consumer needs one.
  - General intervals, which are base.every and lifecycle.every.

### log-stream

- **What it is**: The wire, the serve loop, the browser follower and cross-process ingest for an event-log. It has a closed, versioned message schema. The server sends hello, then replay snapshots, then caughtUp, then live frames that were buffered behind the replay. It serves web-standard SSE and multiplexed WebSocket subscriptions behind one authorize. `./client` runs event-log's `step()` with base backoff and exposes `createLogFeed`, the implementation of event-log/feed's `LogFeed`. `./ingest` is a numbered-batch push client and its handler. All subpaths are neutral: they use Request, Response, FetchLike and WebSocketLike.
- **Public surface**:
```ts
export const WIRE_VERSION = 1;
export const RESET_REASONS: readonly ["behind", "ahead", "pruned", "epoch"];
export const CLOSE_REASONS: readonly ["forbidden", "gone", "bad_cursor", "unavailable", "revoked", "wire_unsupported"];
export type From = Cursor | "head" | null;                       // null = hold nothing; "head" = live only after a window() load
export type ServerMessage<B = TypedBody> = { t: "hello"; wire: number } | { t: "replay"; epoch: string; changes: Change<B>[] }
  | { t: "caughtUp"; cursor: Cursor } | ({ t: "live" } & Frame<B>) | { t: "ephemeral"; body: B }
  | { t: "reset"; reason: ResetReason; cursor: Cursor; replay: "full" | "none" } | { t: "closed"; reason: CloseReason };
export type ClientMessage = { t: "subscribe"; sub: string; scope: string; from: From; wire: number; options?: Json } | { t: "unsubscribe"; sub: string };
export const ServerMessageSchema: z.ZodType<ServerMessage>; export const ClientMessageSchema: z.ZodType<ClientMessage>;
export const StreamFailures: Failures<{ bad_cursor: {}; unauthorized: {}; forbidden: {}; gone: {}; too_large: {}; wire_unsupported: {} }>;
export type StreamFailure = FailureOf<typeof StreamFailures>;
// ./server
export type Authorize = (a: { scope: string; options?: Json; request?: Request }) => Promise<Result<void, StreamFailure>>;
export interface ServeOptions { maxReplay: number; replayPage: { limit: number; maxBytes: number }; keepAliveMs: number; writeTimeoutMs: number;
  clock: Clock; authorize: Authorize; revalidate?(): Promise<boolean>; logger?: Logger }
export function serveScope(log: EventLog, scope: string, from: From, sink: { send(m: ServerMessage): Promise<void>; close(): void }, o: ServeOptions): { done: Promise<void>; stop(): void };
export function sseResponse(o: ServeOptions & { log: EventLog; scope: string; request: Request }): Promise<Response>;
export function createWsSubscriptions(o: ServeOptions & { log: EventLog; send(text: string): void; maxSubscriptions: number }): { handle(raw: unknown): boolean; close(): void };
// ./client
export interface LogTransport { open(scope: string, from: From): Connection }
export function sseTransport(o: { url(scope: string, from: From): string; fetch: FetchLike; headers?(): Record<string, string> }): LogTransport;
export function wsTransport(o: { socket(): WebSocketLike | undefined; ids: IdSource; options?: Json }): LogTransport;   // frames tagged { ch: "log", sub }
export const FOLLOW_PHASES: readonly ["connecting", "replaying", "live", "backing_off", "closed"];
export interface FollowOptions<B> { transport: LogTransport; scope: string; from: From; backoff: BackoffPolicy; clock: Clock; random: Random;
  onChanges(c: Change<B>[]): void; onEphemeral?(b: B): void; onReset(r: ResetMessage | { t: "consumer" }): void | Promise<void>;
  onCaughtUp?(c: Cursor): void; onPhase?(p: FollowPhase): void; onClosed?(r: CloseReason): void }
export function follow<B>(o: FollowOptions<B>): { readonly cursor: Cursor | null; readonly phase: FollowPhase; close(): void };
export function minCursor(heads: readonly Cursor[]): Cursor | null;
export function createLogFeed<B>(o: Omit<FollowOptions<B>, "onChanges" | "onReset" | "onPhase" | "onEphemeral">): LogFeed<B>;
// ./ingest
export type IngestItem<B> = { write: Write<B> } | { publish: B };
export function createPusher<B>(o: { url: string; scope: string; producerId: string; fetch: FetchLike; headers?(): Record<string, string>; clock: Clock; random: Random;
  backoff: BackoffPolicy; batchMs: number; quietMs: number; maxBatchBytes: number; maxBufferBytes: number; onDropped?(n: number): void; logger?: Logger }):
  { push(i: IngestItem<B>): void; flush(): Promise<void>; stop(): Promise<void> };
export function ingestResponse(o: { log: EventLog; scope: string; request: Request; authorize: Authorize; maxBodyBytes: number }): Promise<Response>;
// ./testing  transportContract, describeTransportConformance(make: (log: EventLog) => Promise<LogTransport>, api)
```
- **Rules**:
  - A reset happens when the epoch differs, the cursor is past the head, the cursor is below the floor, or the cursor is more than maxReplay behind. The replay is full only when `head.size <= maxReplay`.
  - Replay pages carry no `from` and no SSE id. caughtUp and live frames carry `<epoch>.<head>` as the SSE id.
  - SSE responses send `retry: 3000`, no-cache, no-transform and `X-Accel-Buffering: no`.
  - Every non-200 HTTP body is the result/http ErrorBody built with `toErrorBody`: 400 bad_cursor, 401, 403, 410 gone, 413 too_large.
  - revalidate runs on every keep-alive. A false result closes the stream as `revoked`.
  - `StreamFailures` declares its own `unauthorized` and `forbidden` kinds, because auth is a later-wave adapter; the app composes `Authorize` from auth's `authenticate`.
  - `createLogFeed` starts `follow()` on its first subscriber and maps delivered changes through `changesToRows`. It maps the phases connecting, backing_off and closed to `offline`, and the reset callback to `onReset`.
  - The ingest handler writes through `createSink(log, scope)` with the producer token. It answers 200 for landed or duplicate and publishes pushed ephemerals locally.
  - `follow()` reconnects through base `retry` under `backoff`, and a connection that reached live starts a fresh count. The pusher sends each batch through base `retry`, keeps one POST in flight and reuses the batch number on retry. Past maxBufferBytes it drops ephemerals first and never drops writes.
- **Depends on**: event-log (root, ./reader, ./feed; ./testing in its tests), base, result, log; zod as a peer; contract-kit for ./testing only.
- **Injected seams**: LogTransport, WebSocketLike (the app's socket, from base), FetchLike, Authorize and revalidate (supplied by the app, typically from auth's `authenticate`), Clock, Random, IdSource, and `logger?: Logger`.
- **Conformance kit**: `transportContract` runs the same cases on SSE and WebSocket, over a memory store and base's fake clock.
  - Server cases:
    - hello comes first, and an old wire value is closed with wire_unsupported;
    - each reset reason, with full or none decided by size;
    - caughtUp comes once;
    - live frames are buffered behind the replay;
    - 'head' gives an immediate caughtUp;
    - each error status carries an ErrorBody;
    - the write timeout ends the stream;
    - a false revalidate closes it as revoked;
    - a drop closes it as gone.
  - Client cases:
    - the backoff schedule;
    - one resubscribe per gap;
    - extend text survives a reconnect mid-stream with no doubled text, including through createLogFeed rows;
    - onReset is awaited;
    - the WebSocket transport multiplexes two scopes.
  - `logFeedContract` from event-log runs against `createLogFeed` over the memory store and the SSE transport, on base's fake clock.
  - Ingest cases:
    - a retried batch lands once;
    - one POST is in flight;
    - an overflow drops ephemerals only;
    - 410 after a drop.
- **Lineage**:
  - nestfinder `apps/api/src/routes/events.ts`, `packages/sdk/src/client-events.ts`, `apps/agent/src/event-push.ts`, `apps/api/src/agent/turns.ts:261-283`: keeps the 10 s write timeout, revalidation on ping, replay test seams, and numbered push batches. Fixes untyped 'app-event' frames, a reset that carried only the head, an ignored bad id, and dedupe stored on the turn row.
  - mobile-code `web/src/store/session-model/projection.ts`, `server/src/transcripts/session-model-http.ts`, `shared/src/session-model.ts`: keeps replaying until caughtUp, min-of-heads on a cold open, socket multiplexing, and per-subscription options. Fixes addressing by machine, backend, session and agent, which becomes a scope plus opaque options.
- **Not included**:
  - A native EventSource transport, because it reconnects with a stale Last-Event-ID and cannot set headers.
  - Several scopes on one SSE connection, because WebSocket covers multiplexing.
  - Its own socket type, because base owns WebSocketLike.

### event-log-postgres

- **What it is**: The event-log store and wakeups on Postgres. The head row, the producers table and the entries live in tables the app names. `writeInTx` joins the caller's transaction, and `pgLogStore` opens its own. Both send `pg_notify` with `{scope, seq}` at commit. Wakeups ride pg-kit's listener on the CloudNativePG -rw service. Reads run inside the app's RLS scope under repeatable read. The `at` column is timestamptz and is converted to epoch ms at the adapter. The package is node.
- **Public surface**:
```ts
export interface PgLogNames { schema: string; entries: string; heads: string; producers: string; channel: string }   // app-chosen
/** heads(scope pk, epoch, seq, floor, size, gone_at); entries(scope, seq, pos, key, rev, field, at, v, body jsonb, type generated),
 *  pk (scope, seq), unique (scope, key) where key is not null, index (scope, pos); producers(scope, producer, last_batch). Optional RLS. */
export function logMigration(n: PgLogNames, o: { id: string; rls?: { setting: string; roles: readonly string[] } }): Migration;
/** Seq from UPDATE heads SET seq = seq + 1 ... RETURNING (commit order = seq order). Call last in a short transaction,
 *  after sink.prepare(); hand the outcome to sink.announce() after commit. */
export function writeInTx<B extends TypedBody>(tx: Queryable, n: PgLogNames, cfg: StoreConfig<B>, scope: string,
  writes: readonly Write<B>[], o?: WriteOptions): Promise<WriteOutcome<B>>;
export function pgLogStore<B extends TypedBody>(o: StoreConfig<B> & { names: PgLogNames; logger?: Logger;
  runInScope<T>(scope: string, mode: "read" | "write", fn: (tx: Queryable) => Promise<T>): Promise<T> }): LogStore<B>;
export function pgWakeups(o: { listener: Listener; channel: string }): Wakeups;
export function pruneAll(q: Queryable, n: PgLogNames, o: { olderThanMs: number; batch: number }): Promise<{ removed: number; scopes: number }>;
export function readHead(q: Queryable, n: PgLogNames, scope: string): Promise<Head>;   // inside an app snapshot; entries may be queried by type
```
  The app registers pruneAll as a lifecycle.every task. It also removes producer rows idle longer than the retention period, so producer ids must be unique per run.
- **Depends on**: event-log, pg-kit (root, ./migrate, ./listen), base, result, log; pg as a peer; pg-test and contract-kit as dev dependencies.
- **Injected seams**: runInScope (the app's RLS transaction), PgLogNames, Listener, StoreConfig.versionOf, and `logger?: Logger`.
- **Conformance kit**: runs event-log's reader, store and hub contracts with vitestApi against pg-test clones. Postgres cases:
  - writeInTx rolls back with the caller, leaving no seq, producer batch or notify;
  - writeInTx works through fromDrizzle and fromKysely;
  - announce fans out before the NOTIFY arrives, and the later wake is a no-op;
  - barrier writers commit in seq order;
  - extend concatenates in SQL;
  - RLS hides other scopes;
  - a listener backend kill causes a re-read with nothing missed;
  - pruneAll raises floors;
  - the migration passes Squawk in ci-workflows' node-gate.
- **Lineage**:
  - mobile-code `transcript-store/src/session-model-store.ts`: keeps the counter on the scope row, revision and position beside the seq, and 'changed' decided in SQL. Product columns become generic.
  - nestfinder `packages/db/src/events.ts`, migration `20261019191034_chat_log`, `turns.ts` last_batch: keeps RLS on the log and batch dedupe. Moves last_batch to the producers table.
- **Not included**: logical replication or WAL fan-out, because NOTIFY suffices at the rates seen and the measurement sets the limit. Its own LISTEN connection.

### pg-test

- **What it is**: The real-Postgres test harness for vitest. A globalSetup factory provisions Postgres from a given URL or a digest-pinned container. It caches a migrated template by fingerprint, clones it per pool slot, resets between files, sweeps stale clones and refuses non-local hosts. `./drift` holds the catalog snapshot (with plane schemas folded under one name), RLS coverage and invalid-index checks. The gate uses guards/snapshot compareSnapshot, which CI refuses to update. pg-kit's own real-engine cases live in this package's suite.
- **Public surface**:
```ts
import type { SnapshotFailure } from "guards/snapshot";
export interface DockerRunner { run(args: readonly string[]): Promise<{ code: number; stdout: string; stderr: string }> }
export interface HarnessOptions { prefix: string; provision: { url?: string; container?: { image: string /* name@sha256 */; label: string; docker?: DockerRunner } };
  allowRemote: boolean; roles?: readonly RoleSpec[]; grants?: readonly GrantSpec[]; migrate(url: string): Promise<void>;
  fingerprint: readonly URL[]; staleAfterMs: number; serverSettings?: Readonly<Record<string, string>>;
  maxConnectionsBudget?: { workers: number; poolMax: number } }
export const HostFailures: Failures<{ remote_host: { host: string } }> = defineFailures({ remote_host: z.object({ host: z.string() }) });
export type HostFailure = FailureOf<typeof HostFailures>;
export function assertLocalHost(url: string, allowRemote: boolean): Result<void, HostFailure>;
export function createGlobalSetup(o: HarnessOptions): (project: TestProject) => Promise<() => Promise<void>>;  // no server => setup fails
export interface TestDatabase { url: string; urlAs(role: string): string; pool(o?: { role?: string; max?: number; searchPath?: readonly string[] }): pg.Pool; close(): Promise<void> }
export function testDatabase(o: { reset: { schemas: readonly string[] | { prefix: string }; reseed: boolean } | "none" }): Promise<TestDatabase>;
export function barrier(parties: number): { arrive(): Promise<void> };
export function locksHeld(q: Queryable, o: { database: string; lockKey?: bigint }): Promise<number>;
// ./drift
export function catalogSnapshot(q: Queryable, o: { schemas: readonly string[] | { prefix: string; as: string }; normalize?(line: string): string }): Promise<string>;
export function checkCatalog(q: Queryable, o: { schemas: readonly string[] | { prefix: string; as: string }; file: URL }): Promise<Result<{ written: boolean }, SnapshotFailure>>; // compareSnapshot
export function rlsCoverage(q: Queryable, o: { schemas: readonly string[]; exempt: readonly string[] }): Promise<{ missing: string[]; staleExemptions: string[] }>;
export function invalidIndexes(q: Queryable): Promise<string[]>;
```
- **Depends on**: pg-kit, result, contract-kit, guards; vitest and pg as peers.
- **Injected seams**: DockerRunner, `migrate(url)` (the app's production runner), and the fingerprint inputs.
- **Conformance kit**: self-tests with a fake DockerRunner and a local Postgres:
  - a remote URL is refused;
  - the template is reused or rebuilt by fingerprint;
  - the sweep drops only prefixed clones;
  - slot reuse resets plane schemas by prefix and reseeds;
  - a missing server fails setup;
  - rlsCoverage flags new tables and stale exemptions;
  - the folded snapshot is stable;
  - barrier releases all parties together.
- **Lineage**:
  - mobile-code `test-support/src/{provision,databases,template,worker,reset,schema-snapshot}.ts`: keeps the pinned container or URL, the labelled reaper, a template built by production runners, per-slot clones reset per file, and the sorted catalog snapshot. Fixes about 590 plane-bound lines, a template rebuilt on every run, and the missing host guard.
  - Designed new: safe server settings, a workers-times-pool budget, pg_locks filtered by database, barrier tests and an RLS-exempt list, implemented as maxConnectionsBudget, locksHeld, barrier and rlsCoverage.
- **Not included**:
  - A per-file clone mode.
  - Savepoint-rollback isolation, because it hides commit-time behaviour.
  - PGlite, because a single connection hides races.
  - Its own snapshot comparison, because guards owns it.

### jobs-postgres

- **What it is**: pg-boss as the transactional outbox. `enqueueInTx` inserts a job through the caller's transaction using pg-boss's per-call db, and stamps the scope from that transaction's own setting. `scopedWorker` runs each job inside withSettings and uses only stamped fields. Install and grant helpers support the owner and runtime role split. It is node, and pg-boss is pinned exactly.
- **Public surface**:
```ts
export const EnqueueFailures: Failures<{ unscoped: {}; scope_mismatch: { field: string } }>;
export type EnqueueFailure = FailureOf<typeof EnqueueFailures>;
export function enqueueInTx<T extends Record<string, Json>>(tx: Queryable, boss: PgBoss, queue: string, data: T,
  o?: { send?: SendOptions; stamp?: { setting: string; field: string } }): Promise<Result<{ id?: string; deduplicated: boolean }, EnqueueFailure>>;  // id set iff not deduplicated
export function installJobs(o: { ownerUrl: string; schema: string }): Promise<void>;         // migrations only, then exit
export function grantJobs(owner: Queryable, o: { schema: string; role: string }): Promise<void>;
export function createJobs(o: { url: string; schema: string; max: number; supervise: boolean }): PgBoss;   // no migrate, no cron
export function scopedWorker<T extends Record<string, Json>>(boss: PgBoss, pool: pg.Pool, queue: string,
  o: { settingsFor(data: T): ScopeSettings | undefined; options?: Omit<WorkOptions, "includeMetadata">; logger?: Logger },
  handler: (job: Job<T>, tx: pg.PoolClient) => Promise<void>): Promise<string>;   // a job without a valid scope fails
```
- **Depends on**: pg-kit, jobs, base, result, log; pg-boss (exact) and pg as peers; pg-test as a dev dependency.
- **Injected seams**: the PgBoss instance, stamp, settingsFor, the runtime-role pool, and `logger?: Logger`.
- **Conformance kit**: on pg-test clones:
  - a rolled-back transaction leaves no job, and a commit leaves exactly one;
  - a deduplicated send returns `deduplicated: true` with no id;
  - the insert works through fromDrizzle and fromKysely;
  - stamp writes the transaction's scope, and returns scope_mismatch or unscoped;
  - scopedWorker fails an unscoped job;
  - the runtime role works jobs but cannot alter the schema.
- **Lineage**:
  - nestfinder `packages/db/src/jobs.ts`: keeps the migrate-only installer, a runtime boss without migration or cron, a stamp from current_setting with conflicts rejected, scoped handler transactions and a separate jobs role. Fixes an enqueue that was 'not transactional with the tx's writes', and thrown errors, which become Result.
- **Not included**:
  - A hand-built outbox and relay.
  - pg-boss cron, because durable slot rows replaced it.
  - Its own LISTEN wake.

### event-log-file

- **What it is**: A LogStore on plain files for single-process apps without a database. Each scope has one append-only NDJSON file and an atomically replaced head.json, and an in-memory index maps keys to their latest line. Compaction is an atomic whole-file rewrite, run on open or when superseded lines pass a ratio. file-lock guarantees a single writer process. The directory is the app's data volume, passed in. The package is node.
- **Public surface**:
```ts
export interface FileLogOptions<B extends TypedBody> extends StoreConfig<B> {
  dir: string;                                              // <dir>/<scope-hash>/{head.json, log.ndjson}
  fsync: boolean;
  compact: { supersededRatio: number; minBytes: number };
  writerLock: Omit<LockOptions, "path"> | "in_process_only";  // file-lock at <dir>/writer.lock
  logger?: Logger;
}
export const FileLogFailures: Failures<{ locked: { holder?: LockHolder }; unusable: { path: string; code: string } }>;
export type FileLogFailure = FailureOf<typeof FileLogFailures>;
/** Open recovers: a torn tail is truncated; head.json behind the log is re-derived; a missing dir => new epoch. */
export function fileLogStore<B extends TypedBody>(o: FileLogOptions<B>): Promise<Result<LogStore<B> & { close(): Promise<void> }, FileLogFailure>>;
```
- **Depends on**: event-log, file-store, file-lock, base, result, log; contract-kit as a dev dependency.
- **Injected seams**: dir, StoreConfig (Clock, versionOf), writerLock options, and `logger?: Logger`.
- **Conformance kit**: runs event-log's reader, store and hub contracts with vitestApi and in-process wakeups. File cases:
  - a crash between the append and the head write reopens with no lost or duplicated seq;
  - a torn tail is truncated;
  - a crash mid-compaction leaves the old file or the new one, never a mix;
  - a second process gets `locked`;
  - the epoch survives a restart and changes when the directory is deleted;
  - the dropScope marker is respected.
- **Lineage**:
  - timetracking `src/app/agent/session.ts` (MEMORY_MAX_EVENTS, trimCount), `threads.ts` appendEvents: keeps a persisted log behind a memory window. Fixes whole-file rewrites, truncation without a floor, a seq taken from the maximum with no epoch, and swallowed failures.
- **Not included**: segments, a manifest or an LRU of scopes, because one small file per scope meets the same contract with less crash-recovery risk. Several writer processes, which need SQLite or Postgres.

### event-log-sqlite

- **What it is**: A LogStore on node:sqlite with the same columns as the Postgres adapter, for single-process SQLite services. Writes use BEGIN IMMEDIATE. A frozen WriteGate surfaces as a rejected write and never as a lost one. It is built last, after event-log-postgres has proven the table shape. It is node, and it declares the lowest Node version on which its suite passes without flags, found by the CI floor leg; if >=22.18.0 passes it keeps the default floor.
- **Public surface**:
```ts
/** <prefix>_heads, <prefix>_entries (scope, seq, pos, key, rev, field, at, v, body), <prefix>_producers; unique (scope, key). */
export function sqliteLogMigration(o: { prefix: string; id: number }): SqliteMigration;
export function sqliteLogStore<B extends TypedBody>(o: StoreConfig<B> & { db: DatabaseSync; prefix: string; gate?: WriteGate; logger?: Logger }): LogStore<B>;
```
- **Depends on**: event-log, sqlite-kit, base, result, log; contract-kit as a dev dependency.
- **Injected seams**: db (opened by sqlite-kit), WriteGate, StoreConfig, and `logger?: Logger`.
- **Conformance kit**: event-log's reader, store and hub contracts with vitestApi. A write under a frozen gate rejects and lands nothing. Epoch, seq and producer batches survive a reopen.
- **Lineage**:
  - mobile-code `docs/research/41-scaling-direction.md` section 4: keeps the single-writer embedded SQLite ruling, which was never built. A shared LogStore makes moving from SQLite to Postgres a store swap.
- **Not included**: cross-process wakeups, because a single process is the premise.

## Vocabulary shared with other domains

Defined here and imported elsewhere:
- **event-log root**:
  - `TypedBody`, `Cursor`, `Entry`, `Write`, `Change`, `Head`, `WriteOutcome` (a status union listed in result's README), `WriteOptions.producer`, `Frame`;
  - the LogReader, LogWriter, LogStore, StoreConfig and Wakeups seams and `EventLog`;
  - `createSink` and `Sink` with `beforeWrite`, `prepare` and `announce`;
  - `EventTypeRegistry`, `StoredBodyFailures` and `StoredBodyFailure`;
  - defineEventTypes (registries expose parseStoredBody(body, v)), composeVersionOf, RESERVED_PREFIXES, SinkOp.
- **Consumers of the event-log root**:
  - agent-sessions' `./log-route` imports only the `SinkOp` and `Write` types. `agentLogRoute({deltas: 'extend' | 'publish'})` returns `(b: AgentEventBody) => readonly SinkOp<AgentEventBody>[]`. It maps item_delta to an extend on key `<itemId>/<channel>` with field `text`, maps item_final to an append plus a remove of that key, and appends everything else. With `publish`, deltas become `{op: 'publish'}` ops.
  - agent-sessions writes through `sinkFor(key)`, which the app builds as `createSink(log, key, { route: agentLogRoute(...) })`, and registers `sinkFor(key).beforeWrite(() => coalescer.drain())`.
  - agent-sessions, approval-gate, ask and agent-view say `key`, and event-log says `scope`. The mapping is 1:1 through createSink.
  - agent-contract registers the agent types with prefix `''` first. ask owns `ask.`, approval-gate owns `proposal.` and agent-view owns `ui.`. galley registers its own prefix, which holds list_changed.
- **event-log/feed**:
  - `LogRow<B>`, `LogFeed<B>` and `changesToRows` are defined here.
  - agent-contract defines `LoggedEvent = LogRow<AgentEventBody>`, and applyEvents reads bodies through `agentEventTypes.parseStoredBody(body, v)`.
  - chat-state imports the `LogFeed` type and receives the instance by injection.
  - event-log/testing/log-feed memoryLogFeed is the only LogFeed fake; chat-state's tests use it.
- **event-log/testing**: `logFeedContract` and `describeLogFeedConformance`, run by log-stream against `createLogFeed`.
- **log-stream**: `WIRE_VERSION`, `RESET_REASONS`, `CLOSE_REASONS`, `From`, `ServerMessage`, `ClientMessage`, `StreamFailures`, `StreamFailure`, `Authorize`, `LogTransport`, `FOLLOW_PHASES`, `follow`, `createLogFeed`, `IngestItem` and `createPusher`. An agent running in another process writes through `createPusher` with producerId set to its turn or session id.
- **pg-kit**:
  - `Queryable` is used by auth/pg, galley's stores and jobs-postgres.
  - Also defined here: `ScopeSettings`, `lockKeyFor`, `ROLE_PROBLEMS`, `RoleFailures` and `RoleFailure`, and `Listener`. ./migrate has `Migration`, `Applier` and `MigrateResult`, which is a status union listed in result's README.
  - ./roles has `RoleSpec`, `GrantSpec`, `rolesManifest` and `rolesManifestSchema`. The k3s publish workflow consumes the manifest JSON.
- **file-store**: `writeFileAtomic`, `quarantine`, `FileFailures` and `FileFailure`, used by cli-pin and galley's Markdown notes. Also `jsonDocument`, `DocFailures`, `DocFailure` and `LineEvent`.
- **sqlite-kit**: `openDatabase`, `migrate`, `SqliteMigration`, `SqliteFailures` and `SqliteFailure`, used by auth and auth-passkey's ./stores/sqlite. Also `WriteGate` and `catalogSnapshot`.
- **cron**: `CronSpec`, `CronFailures`, `CronFailure`, `parseCron`, `isTimeZone`, `nextAfter`, `latestSlot`, `slotsBetween` and `slotKey`.
- **jobs**: `Schedule`, `DueSlot`, `dueSlots`, `startTicker`, `LEASE_OUTCOMES`, `Leased`, `LeaseStore`, `JobContext` and `runLeases`.

Imported from other domains:
- **base**: `Json`, `Cancel`, `Clock`, `every`, `Random`, `IdSource`, `BackoffPolicy`, `backoffDelay` and `retry`, `KeyedLane`, `withTimeout`, `FetchLike`, `WebSocketLike`, and the fakes in ./testing/clock, ./testing/random, ./testing/fetch and ./testing/web-socket.
- **result**: `Result`, `defineFailures`, `FailureOf`, `InvariantError`, and ./http `toErrorBody`.
- **log**: `Logger`. **contract-kit**: `defineContract`, `runContract`, `vitestApi` and `nodeTestApi`; the event-log store adapters take `vitestApi` as a dev dependency to run event-log's contracts.
- **file-lock**: `LockOptions`, `Liveness` and `LockHolder`, used by event-log-file. **guards**: ./snapshot `compareSnapshot` and `SnapshotFailure`. **lifecycle**: `every(PeriodicTask)`, through which apps register pruneAll. **ci-workflows**: node-gate's `squawk` input.

## Measurements before choices are final

- **NOTIFY and hot-row load**: run on galley's CloudNativePG instance with 1, 10 and 50 scopes writing coalesced extend batches at 5 to 10 per second per scope, plus durable finals. Record commit p50 and p99, wake-to-frame latency and head-row lock waits. If commit p99 or lock waits degrade other writes, galley's route switches from `extend` to `publish` with no code change. If the cost of maintaining `Head.size` dominates, size becomes a computed estimate.
- **Reconnect mid-stream on a phone**: background iOS Safari during a long reply, then resume. The text so far must appear exactly once through createLogFeed, and the time to show it is recorded.
- **LISTEN robustness**: kill the listener backend, fail over the primary, and restart the pod during writes. Nothing may be missed, re-reads must happen within the backoff cap, and one connection must serve both the log and job channels on the -rw service.
- **SSE through Traefik from a phone on cellular**: measure first-byte flush, keep-alive against the proxy idle timeout, and HTTP/2 reuse. This sets keepAliveMs and writeTimeoutMs.
- **Transcript size**: count the first app's collapsed entries per scope per week. This sets maxReplay and the window() page size.
- **Ingest**: kill the pusher between POST and response, and confirm the batch lands once. Measure the overflow behaviour at maxBufferBytes.
- **pg-boss at the pinned version**: run enqueueInTx through raw pg, fromDrizzle and fromKysely, in rolled-back and committed transactions under RLS. If the per-call db option is missing, jobs-postgres inserts into pg-boss's table itself.
- **Migration runner and planes**: two runners on a barrier, ten concurrent openPlane calls, lock_timeout under a held lock, INVALID index reporting, and template clone time.
- **event-log-file on local-path volumes**: append plus fsync latency, compaction time at 10k and 100k entries, and recovery after kill -9 during an append and during a compaction.
- **Node floor for node:sqlite**: the CI floor leg runs sqlite-kit's and event-log-sqlite's suites without flags and records the lowest passing Node version; each package keeps the default floor if >=22.18.0 passes.
- **Cron DST**: compare 8 years of transitions in two zones against an independent implementation. Done: cron's `test/reference.test.ts` checks every transition from 2026 to 2033 in Europe/Berlin, America/New_York and Pacific/Auckland, and the day-long jumps of Pacific/Kiritimati, Pacific/Apia and America/Sitka, against a minute-by-minute reading, and agrees.
- **Hub fan-out**: 200 subscribers on one scope with one stalled. The others must keep p99 under 100 ms, and the stalled one must be dropped at maxQueued.

## Open decisions

None for this domain. The publication of wave-2 packages, including cron, waits on keel's release workflow.
