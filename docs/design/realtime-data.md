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
export type TypedBody = { type: string }
export interface Cursor { epoch: string; seq: number }   // epoch [a-z2-7]{1,26}; text "<epoch>.<seq>", parsed at the last "."
export function formatCursor(c: Cursor): string;          // throws InvariantError for a cursor parseCursor would refuse (epoch not [a-z2-7]{1,26}, seq not a whole number from 0)
export function parseCursor(s: string): Cursor | undefined;
export function isEpoch(s: string): boolean;
export function randomEpoch(random: Random): () => string;   // the default newEpoch: 128 random bits as 26 base32 characters
export interface Entry<B = TypedBody> { seq: number; pos: number; at: number; v: number; body: B; key?: string; rev?: number; field?: string }
export type Write<B = TypedBody> = { op: "append"; body: B } | { op: "upsert"; key: string; body: B }   // equal body => no-op, no seq
  | { op: "extend"; key: string; field: string; body: B } | { op: "remove"; key: string };            // absent key => no-op
export type Change<B = TypedBody> = { kind: "entry"; entry: Entry<B> }
  | { kind: "delta"; key: string; seq: number; at: number; v: number; rev: number; field: string; body: B }; // live only
export interface Head { epoch: string; seq: number; floor: number; size: number; gone: boolean }   // floor: highest seq pruned; size: stored entries, tombstones included
export type WriteOutcome<B = TypedBody> = { status: "landed"; from: number; seqs: (number | null)[]; head: Head; changes: Change<B>[] }
  | { status: "duplicate"; head: Head } | { status: "scope_gone" };              // seqs: null for a no-op or a write superseded in the batch
export interface WriteOptions { producer?: { id: string; batch: number } }   // batch <= last landed => duplicate, no seq
export interface PageLimits { limit: number; maxBytes: number }                // maxBytes: UTF-8 bytes of the bodies' JSON
export interface Page<B> { entries: Entry<B>[]; head: Head; more: boolean }   // one snapshot
export interface LogReader<B = TypedBody> { read(scope: string, after: number, o: PageLimits): Promise<Page<B>>;
  window(scope: string, o: { beforePos?: number; limit: number; maxBytes: number }): Promise<Page<B>>; head(scope: string): Promise<Head> }
export interface LogWriter<B = TypedBody> { write(scope: string, w: readonly Write<B>[], o?: WriteOptions): Promise<WriteOutcome<B>>;
  writeWith(scope: string, plan: (get: (key: string) => Promise<Entry<B> | undefined>) => Promise<readonly Write<B>[]>, o?: WriteOptions): Promise<WriteOutcome<B>>;
  prune(scope: string, before: { at?: number; seq?: number }): Promise<{ removed: number; floor: number }>;
  resetScope(scope: string): Promise<Head>; dropScope(scope: string): Promise<void> }
export interface LogStore<B = TypedBody> extends LogReader<B>, LogWriter<B> {}
export interface StoreConfig<B> { clock: Pick<Clock, "now">; versionOf(body: B): number; newEpoch?(): string }
export interface Wakeups { start(onWake: (scope: string, seq: number) => void, onReconnect: () => void): Promise<void>; stop(): Promise<void> }
export interface Frame<B = TypedBody> { epoch: string; from: number; head: number; changes: Change<B>[] }   // covers (from, head]
export const SUBSCRIBER_CLOSE_REASONS: readonly ["dropped", "failed", "gone", "reset"]; export type SubscriberCloseReason = (typeof SUBSCRIBER_CLOSE_REASONS)[number];
export interface Subscriber<B = TypedBody> { frame(f: Frame<B>): void | Promise<void>; ephemeral?(b: B): void; closed?(r: SubscriberCloseReason): void }
export type Subscription = Cancel & { ready: Promise<Head> };                 // ready: the head from which frames are complete
export interface EventLog<B = TypedBody> extends LogReader<B>, LogWriter<B> {   // writes land through o.writer, then announce
  announce(scope: string, o: WriteOutcome<B>): void; publish(scope: string, body: B): void;
  subscribe(scope: string, h: Subscriber<B>): Subscription; onSubscribers(fn: (scope: string, count: number) => void): Cancel;
  start(): Promise<void>; stop(): Promise<void> }
export interface EventLogOptions<B> { reader: LogReader<B>; writer?: LogWriter<B>; wakeups?: Wakeups; clock: Clock; maxQueued: number;
  readPage: PageLimits; logger?: Logger }                                        // no writer => the write methods throw InvariantError
export function createEventLog<B>(o: EventLogOptions<B>): EventLog<B>;
export interface PrunedKey { rev: number; pos: number; removed: boolean }        // what prune leaves of a keyed entry until the key lands again
export interface PlanInput<B extends TypedBody> { writes: readonly Write<B>[]; held(key: string): Entry<B> | undefined;
  pruned(key: string): PrunedKey | undefined; seq: number; at: number; versionOf(body: B): number }
export interface PlannedWrites<B> { seqs: (number | null)[]; entries: Entry<B>[]; changes: Change<B>[]; seq: number }
export function planWrites<B extends TypedBody>(o: PlanInput<B>): PlannedWrites<B>;   // the writer rules as one pure function
export function checkWriteBody<B extends TypedBody>(body: B, versionOf: (b: B) => number, what?: string): void;   // planWrites' body check on its own, body text included
export function checkWrites<B extends TypedBody>(w: readonly Write<B>[], versionOf: (b: B) => number): void;   // the batch as planWrites checks it, before anything lands
export function checkPageLimits(o: PageLimits): void;                         // InvariantError unless limit is whole from 1 and maxBytes from 0
export function takePage<B>(next: (after: Entry<B> | undefined, count: number) => Promise<readonly Entry<B>[]>, o: PageLimits,
  chunk: number): Promise<{ taken: Entry<B>[]; more: boolean }>;              // the page rule over chunked reads
export function checkProducer(o: WriteOptions | undefined): { id: string; batch: number } | undefined;   // InvariantError for an id checkName refuses or a batch that is not whole
export const MAX_NAME_BYTES = 1024;
export function isStorableText(s: string): boolean;               // no U+0000 and no lone surrogate
export function nameProblem(value: unknown): string | undefined;  // a scope, key or producer id: non-empty, <= MAX_NAME_BYTES in UTF-8, storable text
export function checkName(value: string, what: string): string;  export function checkScope(scope: string): string;   // nameProblem's rule, InvariantError
export function unstorableTextAt(body: unknown): (string | number)[] | undefined;   // the path of the first string or property name that is not storable
export function checkBodyText(body: unknown, what?: string): void;   // InvariantError when unstorableTextAt finds one
export function checkWhole(n: number, what: string): number;     // read's after, window's beforePos, prune's before.seq
export function checkFinite(n: number, what: string): number;    // prune's before.at
export function isDuplicateBatch(last: number | undefined, batch: number): boolean;   // batch <= last
export type SinkOp<B> = Write<B> | { op: "publish"; body: B };
export interface SinkOptions<B> { route?(b: B): readonly SinkOp<B>[] }          // default: one append per body
export interface Sink<B extends TypedBody = TypedBody> { readonly scope: string; write(bodies: readonly B[], o?: WriteOptions): Promise<WriteOutcome<B>>;
  apply(ops: readonly SinkOp<B>[], o?: WriteOptions): Promise<WriteOutcome<B>>;   // ready-made ops; write = apply of the routed ops
  prepare(): Promise<void>; announce(o: WriteOutcome<B>): void; beforeWrite(hook: () => Promise<void>): Cancel }
export function createSink<B extends TypedBody>(log: EventLog<TypedBody>, scope: string, o?: SinkOptions<B>): Sink<B>;
export const RESERVED_PREFIXES: readonly ["log.", "ask.", "proposal.", "ui."];
export const StoredBodyFailures: Failures<{ unknown_type: { type: string }; unknown_version: { v: number }; invalid: {} }> =
  defineFailures({ unknown_type: z.object({ type: z.string() }), unknown_version: z.object({ v: z.number() }), invalid: z.object({}) });
export type StoredBodyFailure = FailureOf<typeof StoredBodyFailures>;
export type Body<T extends Record<string, z.ZodType>> = { [K in keyof T]: z.infer<T[K]> }[keyof T];
export interface EventTypeRegistry<T extends Record<string, z.ZodType> = Record<string, z.ZodType>> {
  readonly prefix: string; readonly version: number; readonly types: T;
  parseStoredBody(body: unknown, v: number): Result<Body<T>, StoredBodyFailure> }    // reads older v through upgrade
export interface EventTypesOptions<T extends Record<string, z.ZodType>> { prefix: string; version: number;
  types: T; upgrade?: Record<number, (body: Json) => Json> }                     // types: full type name -> schema; upgrade[n]: v n -> n + 1
export function defineEventTypes<T extends Record<string, z.ZodType>>(o: EventTypesOptions<T>): EventTypeRegistry<T>;
export interface RegisteredTypes { readonly prefix: string; readonly version: number; readonly types: Readonly<Record<string, z.ZodType>> }
export function composeVersionOf(...r: RegisteredTypes[]): (body: TypedBody) => number; // throws InvariantError on any overlap
export const TOMBSTONE_TYPE = "log.removed"; export interface TombstoneBody { type: "log.removed"; key: string }
export const logEventTypes: EventTypeRegistry<{ "log.removed": z.ZodObject<...> }>;  export function isTombstone(body: unknown): body is TombstoneBody;
// ./reader (neutral)
export const READER_PHASES: readonly ["replaying", "live"]; export type ReaderPhase = (typeof READER_PHASES)[number];
export interface ReaderKey { readonly rev: number; readonly field?: string; readonly text?: string }   // text: delivered so far
export interface ReaderState { readonly epoch: string | null; readonly seq: number;   // seq: the cursor
  readonly delivered: number; readonly phase: ReaderPhase; readonly keys: ReadonlyMap<string, ReaderKey> }   // delivered: highest seq delivered or covered
export type ReaderInput<B = TypedBody> = { t: "subscribing" } | { t: "replay"; epoch: string; changes: Change<B>[] }
  | { t: "caughtUp"; cursor: Cursor } | ({ t: "live" } & Frame<B>) | { t: "reset"; cursor: Cursor; replay: "full" | "none" };
export interface ReaderStep<B> { state: ReaderState; deliver: Change<B>[]; resubscribe?: true; resetConsumer?: true }
export function createReader(from: Cursor | null): ReaderState;
export function step<B extends TypedBody>(s: ReaderState, i: ReaderInput<B>): ReaderStep<B>;
export function readerCursor(s: ReaderState): Cursor | null;                     // null: subscribe from nothing
// ./feed (neutral)
export interface LogRow<B = Json> { seq: number; at: number; v: number; body: B; kind?: "entry" | "delta"; key?: string; rev?: number; field?: string }   // changesToRows always sets kind; a row without kind is a whole value
export const FEED_PHASES: readonly ["replaying", "live", "offline"]; export type FeedPhase = (typeof FEED_PHASES)[number];
export interface FeedReset { replay: "full" | "none" }   // full: everything from the start follows; none: only what lands from the reset on
export interface LogFeedHandlers<B> { onRows(r: LogRow<B>[]): void; onReset(r: FeedReset): void; onPhase(p: FeedPhase): void }
export interface LogFeed<B = Json> { subscribe(h: LogFeedHandlers<B>): Cancel }
export function changesToRows<B>(c: readonly Change<B>[]): LogRow<B>[];
// ./testing  logReaderContract: Contract<LogReaderFactory>; logStoreContract: Contract<LogStoreFactory> (every reader case too); hubContract: Contract<HubFactory>
//            LogReaderFactory = (cfg: StoreConfig<TypedBody>) => LogReaderSubject { reader: LogReader; apply(scope, step: SeedStep): Promise<void> }
//            LogStoreFactory = (cfg) => LogStore;  HubFactory = (cfg) => HubSubject { store: LogStore; wakeups: Wakeups;
//              remoteWrite(scope, w, o?: { lost?: boolean }): Promise<WriteOutcome>; reconnect(): Promise<void>; settle(): Promise<void> }
//            SEED_NAMES, SeedName, SeedStep, SeedEntry, SeedScenario, SEED_SCENARIOS, applyToStore(store, scope, step), contractEventTypes (the `test.` registry)
//            LogFeedHarness<B> = { feed: LogFeed<B>; push(rows: LogRow<B>[]): Promise<void>; reset(mode?: FeedReset): Promise<void>; phase(p: FeedPhase): Promise<void> }
//            logFeedContract: Contract<LogFeedHarness<Json>>;  describe{LogReader,LogStore,Hub,LogFeed}Conformance(make: () => subject, api, o?)
// ./testing/log-store  memoryLogStore<B>(cfg: StoreConfig<B> & { notify?(scope, seq): void; random?: Random }): LogStore<B>   (test and dev only; new epoch per instance)
//                      memoryWakeups(): Wakeups & { wake(scope, seq): void; reconnect(): void; readonly started: boolean }
// ./testing/log-feed   memoryLogFeed<B>(): LogFeed<B> & { push(rows: LogRow<B>[]): void; reset(r?: FeedReset): void; phase(p: FeedPhase): void; readonly subscribers: number }
//                      holds the rows pushed since the last reset: a late subscriber gets the current phase, then those rows, then what follows
```
- **Rules the surface implies**:
  - Each write that lands takes the next seq, and a no-op takes none. A batch is atomic, so a key written twice in one batch lands only its last version. No-ops are an upsert of a body equal to the live one at the same version, a remove of an absent or tombstoned key, an extend by `""`, and a key whose batch ends where it started. `planWrites` holds these writer rules as one pure function, for stores that land batches in memory or in files.
  - A remove stores the tombstone `{ type: "log.removed", key }` at a new seq, with `rev + 1` and the same pos, and a later upsert keeps that pos. An extend is a delta only on a key whose stored, live entry was extended on the same field, with only extends of that field in the batch; otherwise it lands as an entry with `field` set. An upsert clears `field`.
  - prune removes entries with `seq < before.seq` or `at < before.at`, and floor becomes the highest seq removed. It keeps a `PrunedKey` (rev, pos, whether it was a tombstone) for each keyed entry it removes until the key lands again, so rev keeps rising and pos never moves. A remove of a pruned live key lands a tombstone, a remove of a pruned tombstone is a no-op, and an upsert of a pruned key always lands. resetScope forgets producers, and a gone scope stays gone through resetScope.
  - Pages hold entries until `limit`, or until the UTF-8 bytes of the bodies' JSON would pass `maxBytes`, and always at least one. window() returns the newest entries by pos below `beforePos`, tombstones left out, oldest first; `more` means older entries remain.
  - `v` is the version of the registry that owns the body's type. The store gets it from `versionOf`, which is `composeVersionOf(...)` of every registry the app uses. event-log's own `log.` registry (the tombstone `log.removed`) is always included. agent-contract registers the agent types first, with prefix `''` (bare names without a dot). A prefix other than `''` ends in `.`. `defineEventTypes` refuses `log.`, a non-empty prefix not ending in `.`, names outside the prefix, dotted bare names, a version below 1 and upgrade steps outside `1..version-1`. `composeVersionOf` takes the wider `RegisteredTypes`, because a registry's type is invariant in its schemas; it refuses the same prefix, a nested prefix or the same type name twice. Bodies are read back through the owning registry's `parseStoredBody(body, v)`, the only stored-body parser, which keeps reading older versions through `upgrade` and returns `unknown_type`, `unknown_version` or `invalid` as a StoredBodyFailure. It judges an older body's type after the upgrade, so a step may rename a type. Writing an unregistered type or a `log.` type is a bug and throws InvariantError, for every write of the batch, superseded ones included.
  - Every writer to a scope goes through `createSink(log, scope, { route })`, including the ingest handler and transactional writers. Sinks of different body types share one `EventLog<TypedBody>`, and createSink writes through its write methods. `route` maps a body to write ops, or to `publish`, which is ephemeral: it gets no seq and stays in this process. Publishes routed before the call's first write go out first; the others go out after the batch lands, and not at all for `duplicate` or `scope_gone`. `apply(ops)` lands ready-made ops (writes, removes included, and publishes) with the same hooks and publish order; `write` is `apply` of the routed ops. A batch of publishes only, with a producer, lands as an empty write that takes no seq but records the producer's batch, and all its publishes wait for it, so a retry is `duplicate` and publishes nothing. Leading publishes of a batch that also writes still go out first, so a retry of that batch repeats them. A sink's `beforeWrite` hook runs before any write to the same scope that another sink starts, and never before its own sink's writes. A write that starts while a hook runs waits for that run and runs it again; the hook writes through its own sink, whose writes belong to the flush. A hook is not re-entered while it runs. Transactional writers call `prepare()` before `writeInTx` and `announce(outcome)` after commit.
  - `announce` and local writes first re-read `(hubCursor, from]` when the hub is behind, so no subscriber ever sees a frame start past its previous head. A notification is only a hint, and each wake re-reads from the hub's cursor for that scope. A wake that arrives during the hub's own write to the scope waits for that write's announce. The hub's resetScope closes subscribers with `reset`, and dropScope with `gone`.
  - The hub holds at most `maxQueued` frames and ephemerals per subscriber that are not yet handled, the one in the handler included. The next item closes the subscriber with `dropped`; a handler that throws or rejects closes it with `failed`. stop() stops the wakeups and waits for queued hub work; it does not close subscriptions.
  - `step()` is the only implementation of the client rules. ReaderInput's server variants are the shapes of log-stream's replay, caughtUp, live and reset messages, and follow() feeds `{ t: "subscribing" }` on every (re)subscribe. A replay is a snapshot and is never gap-checked, and the cursor becomes caughtUp's head. While replaying, a live frame that starts past the cursor is discarded, and one applies only up to a delta the reader cannot place, keeping its cursor there. Once live, a frame that starts past the cursor means a frame was lost, and the reader resubscribes once. A frame from another epoch is dropped. Nothing at or below `delivered` is delivered again. A delta with `rev <= held` is dropped, and `rev > held + 1` is a gap. A full extend value that follows delivered deltas yields only the unseen suffix. A value that is not a prefix extension asks for `resetConsumer` and a resubscribe from nothing, and a server reset also asks for `resetConsumer`. A tombstone clears the key's state.
  - Every store shares the page and producer rules through `checkPageLimits`, `takePage`, `checkProducer` and `isDuplicateBatch`, checks a batch as `planWrites` does through `checkWrites` (a body alone through `checkWriteBody`), and refuses the same names, body strings and bounds through `checkName`, `checkScope`, `checkBodyText`, `checkWhole` and `checkFinite`, each with InvariantError and before storage is touched: names non-empty, at most MAX_NAME_BYTES (1024) in UTF-8, no U+0000 or lone surrogate; body strings, property names included, without either; read and prune bounds whole, times finite. The store contract checks each, and a refusal is a rejected promise, never a synchronous throw; memoryLogStore and event-log-postgres use them, and log-stream's ingest handler checks pushed writes with `checkWriteBody` before it applies them. `takePage` asks `next` for one more entry than still fits, at most `chunk` at a time, so a full page also learns whether anything follows it.
  - `changesToRows` maps delivered changes to rows. An entry becomes `{seq, at, v, body}` with kind "entry" and the entry's key, rev and field when it has them. A delta becomes a row of kind "delta" with key, rev and field, whose body carries the unseen text, with the seq that step() delivered. A consumer replaces on an entry and appends on a delta. An upsert followed by extends gives an entry for the upsert, an entry for the first extend (the whole value) and deltas after it.
  - `memoryLogFeed` in ./testing/log-feed is the only LogFeed fake.
- **Depends on**: base, result, log; zod as a peer; contract-kit for ./testing only.
- **Injected seams**: LogReader and LogWriter (storage), Wakeups (cross-process hints), LogFeed (the client row feed), StoreConfig.versionOf, newEpoch, Clock, Random (behind `randomEpoch`, the default epoch source), and `logger?: Logger`. The package's `keel.seams` lists 'log-store' and 'log-feed'.
- **Conformance kit**:
  - Subjects are factories that take the contract's StoreConfig (base's fake clock and the `test.` types), so adapters run the same cases through their own write paths and notification channels, with no sleeps.
  - `logReaderContract` drives each SEED_SCENARIOS case (append, supersede, extend, remove, noop, prune, reset, drop, oversized, producer_retry) through the implementation's own write path. The prune scenario prunes a keyed entry and rewrites the key. It checks that reads are collapsed and in seq order, return at least one entry even when that entry exceeds maxBytes, keep pos stable and rev rising, page windows backwards by pos without tombstones in one snapshot, and report floor, epoch and gone correctly.
  - `logStoreContract` runs every reader case and adds the writer rules: dense seqs, no-ops take no seq, extend concatenation, last-in-batch, producer duplicates, an empty producer batch taking no seq but being recorded, resetScope forgetting producers, scope_gone after a drop, per-scope serialization on a barrier with no blocking across scopes, writeWith sees the committed value, a pruned key continuing its rev and pos, and reserved or unregistered types throwing even when superseded or removed later in the batch.
  - `hubContract` runs on base's fake clock. It covers ready-then-read losing nothing, single fan-out with extend as a delta, announce after a racing remote write, no-op wakes, dropping a slow subscriber at maxQueued, a throwing handler closing its subscriber with `failed`, re-reading on reconnect, onSubscribers counts, publish ordering after an awaited write, a beforeWrite hook flushing before another sink's write, a hook in flight holding back every other sink's write until it has flushed, the hook not running before its own sink's write, and a reset closing subscribers with `reset` and a drop with `gone`.
  - `logFeedContract` runs over a `LogFeedHarness`:
    - rows arrive in seq order;
    - each row arrives once;
    - onReset is delivered before the rows that follow it. The harness exercises both full replay and no replay, and the subscriber sees the requested mode;
    - onPhase reports replaying, then live;
    - Cancel stops delivery;
    - a second subscriber gets the same rows: a late subscriber's rows since its last reset equal an early subscriber's, and it gets the current phase.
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
export interface PoolOptions { url: string; applicationName: string; max: number; connectionTimeoutMs?: number /* 10 000 */; idleTimeoutMs?: number;
  statementTimeoutMs?: number; searchPath?: readonly string[] /* lower-case identifiers */; logger?: Logger }   // errors are logged, never crash
export function createPool(o: PoolOptions): pg.Pool;                            // every client it opens gets an error listener
export function guardPool<P extends { on(e: "error", fn: (e: Error) => void): unknown }>(pool: P, logger?: Logger): P;
export const ConnectFailures: Failures<{ timeout: { attempts: number } }>;
export type ConnectFailure = FailureOf<typeof ConnectFailures>;
export function connectWithRetry(url: string, o: { timeoutMs: number; clock: Clock; random: Random; backoff: BackoffPolicy }): Promise<Result<pg.Client, ConnectFailure>>;
export type ScopeSettings = Readonly<Record<string, string>>;        // RLS settings only
export function settingsStatement(s: ScopeSettings): { text: string; values: string[] };   // set_config(k, v, true); empty value is a bug
export const SERIALIZABLE_BACKOFF: BackoffPolicy;   // { baseMs: 20, maxMs: 1_000, jitter: "equal" }
export interface SerializableOptions { retries: number; backoff?: BackoffPolicy /* SERIALIZABLE_BACKOFF */; clock: Clock; random: Random }
export interface TransactionOptions { snapshot?: true; serializable?: SerializableOptions }
export function withSettings<T>(pool: pg.Pool, s: ScopeSettings, fn: (tx: pg.PoolClient) => Promise<T>, o?: TransactionOptions): Promise<T>;   // pauses before each retry
export function withTransaction<T>(pool: pg.Pool, fn: (tx: pg.PoolClient) => Promise<T>, o?: TransactionOptions): Promise<T>;   // withSettings without settings, for tables without RLS
export function currentSetting(q: Queryable, name: string): Promise<string | undefined>;
export function xactLock(tx: Queryable, key: bigint): Promise<void>; export function lockKeyFor(namespace: string): bigint;
export const ROLE_PROBLEMS: readonly ["wrong_user", "superuser", "bypasses_rls", "owns_relations", "member_of_owner"];
export type RoleProblem = (typeof ROLE_PROBLEMS)[number];
export const RoleFailures: Failures<{ role_invalid: { problems: { kind: RoleProblem; detail: string }[] } }>;
export type RoleFailure = FailureOf<typeof RoleFailures>;
export function checkRuntimeRole(q: Queryable, o: { expected: string; ownerRole: string }): Promise<Result<void, RoleFailure>>;
export const MAX_IDENTIFIER_BYTES: 63;
export function checkIdentifier(name: string, what: string, maxBytes?: number /* 1..63, default 63 */): string;   // lower-case ASCII identifier, else InvariantError
export function checkUnreserved(name: string, what: string, maxBytes?: number): string;                         // also refuses pg_
export function quoteIdentifier(name: string, what: string): string;                                            // checked, then double-quoted; never escapes
export function qualifiedName(name: string, what: string): { schema?: string; table: string };                  // "table" or "schema.table", each part checked
export function errorText(e: unknown): string;                                                                  // "<SQLSTATE>: <message>", the message alone without a code
// ./orm
export interface DrizzleQuery { getSQL(): unknown }                             // what drizzle-orm's `sql` returns
export interface DrizzleExecutor { execute(query: DrizzleQuery | string): PromiseLike<unknown> }
export interface DrizzleSqlTag { (strings: TemplateStringsArray, ...params: unknown[]): DrizzleQuery; param(value: unknown): unknown }   // drizzle-orm's `sql`
export interface KyselyCompiledQuery { readonly sql: string; readonly parameters: readonly unknown[]; readonly query: unknown; readonly queryId: unknown }
export interface KyselyCompilable { compile(): KyselyCompiledQuery }
export interface KyselyQueryResult<R> { readonly rows: R[]; readonly numAffectedRows?: bigint }
export interface KyselyExecutor { executeQuery<R>(query: KyselyCompiledQuery | KyselyCompilable): Promise<KyselyQueryResult<R>> }
export function fromDrizzle(tx: DrizzleExecutor, sqlTag: DrizzleSqlTag): Queryable;   // each $n bound through sqlTag.param
export function fromKysely(db: KyselyExecutor): Queryable;                      // loads kysely on its first query
// ./listen
export interface Listener { listen(channel: string, fn: (payload: string) => void): Cancel; onReconnect(fn: () => void): Cancel;
  start(): Promise<void>; stop(): Promise<void> }
export interface ListenerOptions { directUrl: string; applicationName: string; backoff: BackoffPolicy; clock: Clock; random: Random;
  connectTimeoutMs?: number /* 10 000 */; logger?: Logger }
export function createListener(o: ListenerOptions): Listener;
// ./migrate
export interface Migration { id: string; sql: string; transactional: boolean; checksum: string }
export const NO_TRANSACTION_MARKER: "-- migrate: no-transaction";                // the migration's first line
export function defineMigration(o: { id: string; sql: string }): Migration;     // checksum: SHA-256 hex of the LF-normalised text
export function sqlDir(dir: URL): Migration[];                                  // *.sql in name order, through defineMigration
export interface Applier { name: string; pending(c: Queryable): Promise<string[]>;
  apply(c: pg.ClientBase, o: { lockTimeout: string; statementTimeout: string }): Promise<string[]>;
  drift?(c: Queryable): Promise<string[]> }                                     // without drift an applier never reports drift
export function ledgerApplier(o: { migrations: readonly Migration[]; ledger: string }): Applier;   // DDL + ledger row in one tx
export function callbackApplier(o: { name: string; pending: Applier["pending"]; apply(c: pg.ClientBase): Promise<string[]> }): Applier;
export type MigrateResult = { status: "applied"; ids: string[] } | { status: "current" } | { status: "lock_wait_exceeded" }
  | { status: "failed"; applier: string; id?: string; error: string; applied: string[]; invalidIndexes: string[] } | { status: "drift"; ids: string[] };
export interface MigrateOptions { connection: { directUrl: string } | { client: pg.ClientBase }; lockKey: bigint; appliers: readonly Applier[];
  lockWaitMs: number; lockTimeout: string; statementTimeout: string; clock: Clock; logger?: Logger }
export function runMigrations(o: MigrateOptions): Promise<MigrateResult>;
export const PendingFailures: Failures<{ pending: { applier: string; ids: string[] } }>;
export type PendingFailure = FailureOf<typeof PendingFailures>;
export function waitForMigrations(o: { q: Queryable; appliers: readonly Applier[]; timeoutMs: number; clock: Clock }): Promise<Result<void, PendingFailure>>;
export function invalidIndexes(q: Queryable): Promise<string[]>;   // every INVALID index as schema.index, quote_ident per part, in name order
// ./plane
export function schemaNameFor(prefix: string, id: string): string;
export function ensureSchema(q: Queryable, schema: string): Promise<void>;
export interface PlaneOptions { admin: pg.Pool; schema: string; appliers(schema: string): readonly Applier[]; lockWaitMs: number;
  lockTimeout: string; statementTimeout: string; clock: Clock; logger?: Logger }
export function openPlane(o: PlaneOptions): Promise<MigrateResult>;
// ./roles
export interface RoleSpec { name: string; login: boolean; password?: () => Promise<string>; secretName?: string; bypassRls?: boolean; memberOf?: readonly string[]; connectionLimit?: number }
export interface GrantSpec { role: string; schema: string; tables?: "select" | "rw" | "all"; sequences?: boolean; functions?: boolean; defaultsFrom?: string }
export function ensureRoles(admin: Queryable, roles: readonly RoleSpec[]): Promise<{ created: string[]; altered: string[] }>;
export function applyGrants(owner: Queryable, grants: readonly GrantSpec[]): Promise<void>;
export interface ManifestRole { name: string; login: boolean; bypassRls: boolean; memberOf: string[]; connectionLimit: number; secretName?: string }
export interface RolesManifest { version: 1; roles: ManifestRole[] }
export const rolesManifestSchema: z.ZodType<RolesManifest>;           // strict: no passwords, so a password key does not parse
export function rolesManifest(roles: readonly RoleSpec[]): RolesManifest;
```
- **Rules**:
  - Migrations run on a dedicated connection under a session advisory lock, or on a given client that is never a transaction pooler. Each migration runs under lock_timeout and statement_timeout with a checksummed ledger. A checksum change is drift, reported by the applier's `drift`; drift in any applier stops the run before anything is applied. A no-transaction migration is one statement; defineMigration refuses a second one. `failed.invalidIndexes` names each index as `schema.index`, whatever the search_path, as `invalidIndexes` reads them.
  - The runner takes the session lock by polling `pg_try_advisory_lock` every 100 ms on the clock for at most `lockWaitMs` (0 tries once). A waiter blocked in `pg_advisory_lock` would hold a snapshot that `CREATE INDEX CONCURRENTLY` in the holder's migration waits for.
  - runMigrations never rejects for an operational failure. `failed.applier` is `""` when the connection, the lock or the plane's CREATE SCHEMA failed before any applier ran, and when the unlock failed afterwards. A failing applier's transaction is rolled back before the follow-up queries and the unlock, so a given client ends outside any transaction with the lock released. `failed.applied` lists the ids the run committed before the failure, earlier appliers' and the failing applier's own (and the whole run's when only the unlock failed), and the failing applier's share is logged as `pg.migrate.applied`. A lock key outside int64 is an InvariantError, here as in xactLock. The lock key, lockWaitMs and unique applier names are checked before any connection is opened.
  - Planes run `ensureSchema` (where 23505 or 42P06 count as success) and then migrate under `lockKeyFor(schema)` on a connection of their own from `admin`, with search_path pinned to the schema for the run and restored after it. `schemaNameFor` maps the id to lower case with every character outside `[a-z0-9]` as `_`; a name longer than 54 bytes is cut to 54 and ends in `_` plus 8 hex characters of the mapped id's SHA-256.
  - Names pg-kit puts into SQL (schemas, roles, ledger tables, searchPath entries) are lower-case identifiers of at most 63 bytes, and role names, plane prefixes and the schemas pg-kit creates (plane and ledger schemas) starting with `pg_` are refused, and the prefix `pg`, whose schema names would start with `pg_`. Values are always bound parameters. `settingsStatement` refuses an empty map, an empty value and any name that is not a dotted custom setting. The checks are exported from the root (checkIdentifier, checkUnreserved, quoteIdentifier, qualifiedName), and packages that interpolate app-given names (event-log-postgres, pg-test) use them instead of their own. Their errors never echo the rejected text. checkIdentifier admits SQL reserved words such as `user` or `order`, so a caller that interpolates an app-given name quotes it with quoteIdentifier.
  - `guardPool` guards a pool's checked-out clients as well as its idle ones; call it before the first checkout. withSettings destroys its connection on an error or a failed rollback. A serializable transaction runs again on 40001 or 40P01, up to `retries` more times. Before each retry it returns the connection and pauses on the clock for base's backoffDelay under `backoff` (default SERIALIZABLE_BACKOFF, so each pause is at least half its ceiling), because a retry that starts while the winner is past its serialization check but not yet visible (its commit flush) meets the same conflict again. `retries` stays the budget; a backoff with maxAttempts is an InvariantError.
  - `MigrateResult` keeps its status union because the status is domain data.
  - `connectWithRetry` runs each connect through base `retry` under `backoff` and retries every connect failure. Its one failure is `timeout`, authentication errors included (28P01 is retried, because a role not yet created answers the same); alert on the cause. `timeoutMs` bounds each connect, and `ConnectFailures.timeout.attempts` counts every connect made, the first included. The listener reconnects through base `retry` in the same way and keeps trying while started; `onReconnect` fires once every channel is LISTENed again. Channels registered before `start()` are LISTENed before it resolves; a channel added to a running listener is LISTENed without waiting, so a notification committed in that gap is lost, and consumers register their channels before starting it.
  - Production roles come from one RoleSpec list. The app's build writes `rolesManifest` as JSON, and the `k3s-publish` workflow renders it to CloudNativePG managed.roles. `secretName` names the password secret so the manifest never carries a password. `ensureRoles` creates the same roles in tests and on other hosts.
  - ./orm imports neither ORM statically, not even types; the real ORM types satisfy its interfaces. fromKysely loads kysely on its first query.
  - Queryable, ScopeSettings and lockKeyFor live only in the root, and Migration, Applier and invalidIndexes only in ./migrate. There are no cross-subpath re-exports.
- **Depends on**: base, result, log; pg 8.x, `@types/pg` (^8; the declarations reach pg's types and pg ships none) and zod as peers; drizzle-orm and kysely as optional peers for ./orm only.
- **Injected seams**: pg.Pool, pg.Client and pg.ClientBase, Applier, `appliers(schema)` for planes, Clock, Random and BackoffPolicy (connect, the listener and the serializable retry), and `logger?: Logger`. pg-kit has no `./testing` subpath: its seams are pg's own types, and an Applier means something only against a real server.
- **Conformance kit**:
  - The real-Postgres cases run in pg-test's suite (`packages/pg-test/test/pg-kit-*.db.test.ts`), so pg-kit has no dev dependency on pg-test, which keeps the graph acyclic (pg-test depends on pg-kit). They cover:
    - settings scoping without leaks across pooled connections;
    - snapshot read-only, and serializable retry on 40001 with the winner's commit held 30 ms by commit_delay (honoured only with fsync on): a retry starts while that commit is held and the loser succeeds within `retries: 3`;
    - guardPool on a pg.Pool built elsewhere, and createPool, surviving pg_terminate_backend of idle and checked-out connections;
    - each role problem;
    - two runners on a barrier giving one 'applied' and one 'current', with a no-transaction `CREATE INDEX CONCURRENTLY` among the migrations;
    - lock_wait_exceeded, lock_timeout and statement_timeout inside a migration, the INVALID index report, drift applying nothing, and callbackApplier under the same lock with a given client getting its settings back, including a migrator that throws inside its own transaction;
    - ten concurrent openPlane calls giving one apply;
    - stable schemaNameFor truncation, and the CREATE SCHEMA race;
    - searchPath resolution;
    - ORM adapters rolling back with their transaction;
    - the listener re-LISTENing every channel after a backend kill;
    - idempotent ensureRoles, and applyGrants with default privileges;
    - invalidIndexes after a failed `CREATE INDEX CONCURRENTLY`, schema-qualified under a plane's pinned search_path, a mixed-case schema quoted, the list equal to `failed.invalidIndexes` and empty after `DROP INDEX` of the reported name;
    - a 63-byte quoteIdentifier name accepted by the server and kept exactly.
  - Unit tests need no database: identifier checks with hostile names, invalidIndexes on a fake Queryable, settings statements, lock keys, sqlDir, schemaNameFor, MigrateResult shaping on a scripted client with lock polling on the fake clock, waitForMigrations, the manifest (it parses with rolesManifestSchema and carries no password), the pool guard, connect timeouts on the fake clock, and ORM placeholder binding.
- **Lineage**:
  - mobile-code `db/src/index.ts`, `db/src/pool-errors.ts`, `db/src/plane.ts`: keeps atomic DDL plus ledger rows, destroying poisoned connections, schema-per-account planes with a pinned search_path, and the CREATE SCHEMA race treated as success. Fixes an optional lock taken on a pooled client, an interpolated migration name, and missing timeouts, checksums and no-transaction support.
  - nestfinder `packages/db/src/scope.ts`, `migrate.ts`, `jobs.ts:62-82`, `apps/api/src/boot.ts:32`: keeps settings helpers, several ledgers under one runner, and reading the scope from the transaction. Fixes three weaker role checks and an unguarded pool.
- **Not included**:
  - A query builder or row codegen, because Kysely and kanel need no wrapper.
  - Down migrations, because migrations are forward-only.
  - A transaction-pooler path for LISTEN or migrations.

### file-store

- **What it is**: Small-data storage for apps without a database. It provides atomic file replacement behind an injectable fs seam, and JSON documents stored as `{v, data}`. Documents are validated by zod, upgraded by stored version, serialized in-process on base's KeyedLane, compare-and-swapped across processes under a file-lock lock, and quarantined when corrupt. `./ndjson` provides crash-tolerant append-only line files. Every subpath is node. Other packages use it for secret files (0600 under 0700 directories, the defaults) and for cli-pin's quarantine of a mismatched install (its stage is a folder rename, not an atomic file write).
- **Public surface**:
```ts
export interface FileStat { mtimeMs: number; size: number; ino: number }
export interface AtomicFs { writeFile(p: string, d: string | Uint8Array, mode: number, fsync: boolean): Promise<void>; chmod(p: string, m: number): Promise<void>;
  rename(a: string, b: string): Promise<void>; unlink(p: string): Promise<void>; mkdir(d: string, m?: number): Promise<void>;
  stat(p: string): Promise<FileStat | undefined> }                              // writeFile creates exclusively; unlink of a missing file is fine
export const nodeAtomicFs: AtomicFs;
export interface AtomicWriteOptions { mode?: number /* 0o600 */; fsync?: boolean /* false */; mkdir?: boolean /* true */; dirMode?: number /* 0o700 */;
  beforeRename?(): void | Promise<void> }                                       // a throw aborts the write and reaches the caller
export const FileFailures: Failures<{ io: { step: "write" | "chmod" | "rename" | "mkdir"; code: string; path: string } }>;   // path: the target file, for every step
export type FileFailure = FailureOf<typeof FileFailures>;
export function writeFileAtomic(path: string, data: string | Uint8Array, o?: AtomicWriteOptions, fs?: AtomicFs): Promise<Result<void, FileFailure>>;
export function writeFileAtomicSync(path: string, data: string | Uint8Array, o?: AtomicWriteOptions): Result<void, FileFailure>;
export function createFileAtomicSync(path: string, data: string | Uint8Array, o?: Omit<AtomicWriteOptions, "beforeRename">): Result<"created" | "exists", FileFailure>;
  // create unless present: the staged temp hard-linked into place; without hard links an exclusive create
export function quarantine(path: string, clock: Pick<Clock, "now">, fs?: AtomicFs): Promise<string | null>;
export const DocFailures: Failures<{ corrupt: { quarantinedTo: string | null }; too_new: { stored: number; known: number };
  conflict: { holder?: LockHolderInfo }; io: { code: string } }>;   // holder: file-lock's record without its token (LockHolderInfoSchema) when the cas lock was held; absent when the file was replaced since it was read
export type DocFailure = FailureOf<typeof DocFailures>;
export interface DocumentRead<T> { value: T; revision: string }
export interface DocumentChange<T> { changed: boolean; value?: T; revision?: string }   // value and revision set iff changed
export interface UpdateOptions { retries: number }                              // default 0; a retry re-reads at once
export interface JsonDocument<T> {
  read(): Promise<Result<DocumentRead<T> | null, DocFailure>>;                  // null = missing
  update(fn: (current: T | undefined) => T | undefined, o?: UpdateOptions): Promise<Result<DocumentChange<T>, DocFailure>>;
  replace(value: T): Promise<Result<DocumentChange<T>, DocFailure>>;            // update(() => value)
}
export const CROSS_PROCESS: readonly ["cas", "single_process"]; export type CrossProcess = (typeof CROSS_PROCESS)[number];
export interface JsonDocumentOptions<T> { path: string; schema: z.ZodType<T>; version: number; upgrade?: Readonly<Record<number, (old: Json) => Json>>;
  mode?: number; fsync?: boolean; crossProcess: CrossProcess; lane?: KeyedLane; fs?: AtomicFs; clock: Pick<Clock, "now"> }
export function jsonDocument<T>(o: JsonDocumentOptions<T>): JsonDocument<T>;
// ./ndjson
export interface AppendOptions { fsync: boolean; mode?: number /* 0o600, for a file the append creates */ }
export type JsonCompatible<T>;   // T when JSON.stringify writes every T as the JSON it reads back as (interfaces and optional fields included), else never; objects with methods, toJSON included, and unknown are refused; any switches the check off
export function appendLines<T>(path: string, values: readonly T[] & NoInfer<readonly JsonCompatible<T>[]>, o: AppendOptions): Promise<Result<{ end: number }, FileFailure>>;
export type LineEvent = { kind: "value"; value: Json; offset: number; end: number } | { kind: "malformed"; raw: string; offset: number; end: number }
  | { kind: "torn_tail"; offset: number } | { kind: "read_failed"; code: string; offset: number };   // read_failed: terminal
export interface ReadLinesOptions { from?: number }
export function readLines(path: string, o?: ReadLinesOptions): AsyncIterable<LineEvent>;   // never rejects; a missing file has no lines
export function truncateAt(path: string, offset: number): Promise<Result<void, FileFailure>>;   // never extends a file; fsyncs; a bad offset rejects with InvariantError
// ./testing        atomicFsContract: Contract<AtomicFsSubject>, describeAtomicFsConformance(make, api, o?)
//                  AtomicFsSubject { fs: AtomicFs; dir: string; inspect(path): Promise<{ data: string; mode: number } | undefined>; list(): Promise<readonly string[]> }
// ./testing/atomic-fs  FAULT_STEPS = ["write", "chmod", "rename"]; FaultStep; FaultyFsOptions { failAt: FaultStep; base?: AtomicFs }
//                      faultyFs(o: FaultyFsOptions): AtomicFs   // fails its step on every call with EIO; a failing write leaves a half-written temp
```
- **Rules**:
  - A revision is `ino:size:mtimeMs`. read() takes it from the open file, and a write from the staged temp, which the rename keeps.
  - With `cas`, a write takes file-lock's `tryAcquire` on `.<name>.cas-lock` beside the document, with pid liveness, and holds it across the revision check and the rename; quarantine takes the same lock around its own check and move. A held lock is `conflict` at once and never waits; an unusable lock is `io` with file-lock's errno as the code. A lock left by a dead process on this host is reclaimed at once, and a live holder is never judged stale by a clock. A holder that died on another host, or whose pid was reused, holds until the lock is removed by hand or that process ends. `single_process` takes no lock and relies on the lane.
  - Documents without a lane share one module-level KeyedLane, keyed by the resolved path. replace is `update(() => value)`, with the same conflict, too_new and corrupt handling.
  - An update returning undefined, or a value equal to the current one in canonical JSON (base's `stableStringify`), gives `changed: false` and writes nothing, even when the stored v is older.
  - Corrupt means unparseable JSON, a malformed `{v, data}` envelope, or data that fails the schema after upgrade. An upgrade step that throws anything but an InvariantError counts as corrupt too. A corrupt file is quarantined only if it is still the file that was read; otherwise `quarantinedTo` is null and the file stays for a later call.
  - Bugs throw InvariantError: a version that is not a whole number of at least 1, an upgrade key outside `[1, version-1]` or keys that do not run unbroken to version-1 (both at jsonDocument), a stored version below the first upgrade key met at read, a written value that does not read back through the schema after a JSON round trip, a negative or fractional offset, NaN, Infinity, a cycle or a bigint in a value given to appendLines (nothing is written), and a beforeRename that returns a promise in writeFileAtomicSync. Bugs in the arguments of async calls reject; they never throw synchronously (for readLines, the first step of the iteration rejects).
  - nodeAtomicFs.mkdir reports a non-directory in the way as `ENOTDIR`, whether it is the target directory or one above it. A temp left by a writer killed before its rename is never swept, because a temp's name carries a pid but no host.
  - appendLines starts on a new line after a torn tail and returns the file's size afterwards as `end`. A write or fsync that fails cuts the file back to its size before the append, best effort. readLines reads lines in 64 KiB chunks; a line that is not valid UTF-8 or not JSON is `malformed`. When the file cannot be opened (any error but ENOENT) or a read fails partway, the iteration ends with one `read_failed` event whose offset is where every earlier line was reported, so a later `readLines` from it resumes cleanly.
- **Depends on**: base, result, file-lock; zod as a peer; contract-kit for ./testing only.
- **Injected seams**: AtomicFs (crash injection), KeyedLane, Clock. AtomicFs carries every step of a document write and the quarantine; reads go to node:fs, and the cas lock works on node:fs through file-lock, outside the seam.
- **Conformance kit**:
  - `atomicFsContract` runs on nodeAtomicFs. It covers each seam method (exclusive create, exact chmod, a rename giving a new inode, unlink of a missing file, recursive mkdir, stat undefined when missing) and a throwing beforeRename. With faultyFs failing the write, chmod and rename steps in turn, each failure leaves the old file intact and no temp file behind, and the mode is never widened, on the staged temp and by default.
  - Document tests:
    - two processes racing with cas give one write and one `conflict`, and the retry succeeds;
    - two writers held past their reads give one write and one `conflict`;
    - a held lock leaves a corrupt file in place, quarantined once the lock is released;
    - a lock held by a live writer gives `conflict`, and one left by a dead pid on this host is reclaimed;
    - a lock path that cannot be used gives `io` and leaves the document as it was;
    - `single_process` takes no lock;
    - an update that returns an equal value gives `changed: false` with no value or revision, and writes nothing;
    - an older v runs the upgrade chain;
    - a newer v gives too_new and the file is never overwritten;
    - corrupt JSON is quarantined once.
  - Line-file tests:
    - readLines reports torn tails and malformed lines;
    - a path that cannot be read ends in `read_failed`;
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
export interface OpenOptions { path: string; busyTimeoutMs: number; synchronous: "NORMAL" | "FULL"; foreignKeys: boolean; readOnly?: boolean;
  clock?: Pick<Clock, "now"> /* systemClock() */ }
export const SqliteFailures: Failures<{ unusable: { path: string; code: string }; busy: { path: string; waitedMs: number }; too_new: { at: number; known: number };
  migration_failed: { id: number; error: string }; frozen: {} }>;   // unusable.code: SQLite's primary result code name (SQLITE_CANTOPEN, SQLITE_NOTADB, SQLITE_READONLY, ...) or "not_wal"
export type SqliteFailure = FailureOf<typeof SqliteFailures>;
export type OpenFailure = Extract<SqliteFailure, { kind: "unusable" | "busy" }>;
export type MigrateFailure = Extract<SqliteFailure, { kind: "too_new" | "migration_failed" | "frozen" }>;
export type FrozenFailure = Extract<SqliteFailure, { kind: "frozen" }>;
export type SqliteCode;                                               // the 29 primary result code names, SQLITE_OK to SQLITE_WARNING
export function sqliteCodeOf(error: unknown): SqliteCode | undefined;   // the primary code of an Error node:sqlite threw (code ERR_SQLITE_ERROR); undefined for anything else
export function openDatabase(o: OpenOptions, logger?: Logger): Result<DatabaseSync, OpenFailure>;   // journal_mode=WAL always
export interface SqliteMigration { id: number; name: string; up: string | ((db: DatabaseSync) => void); foreignKeysOff?: boolean }
export function migrate(db: DatabaseSync, ms: readonly SqliteMigration[]): Result<{ from: number; to: number }, MigrateFailure>; // from === to: current
export type TransactionMode = "immediate" | "deferred";
export function transaction<T>(db: DatabaseSync, fn: () => T, mode?: TransactionMode): T;   // immediate by default; nested calls use savepoints
export interface WriteGate { readonly frozen: boolean; freeze(): { frozenAt: number }; thaw(): void; check(): Result<void, FrozenFailure> }
export function createWriteGate(db: DatabaseSync, clock: Pick<Clock, "now">): WriteGate;
export function catalogSnapshot(db: DatabaseSync): string;            // input to guards/snapshot compareSnapshot
// ./testing/database  memoryDatabase(ms: readonly SqliteMigration[]): DatabaseSync   // :memory:, foreign keys on, migrated; a failure throws InvariantError
```
  `migrate` returns a plain Result rather than a status union; auth's and auth-passkey's ./stores/sqlite consume it in that form.
- **Rules**:
  - openDatabase sets busy_timeout first, then journal_mode=WAL (checked), synchronous and foreign_keys. SQLite skips the busy handler when the switch to WAL meets a write lock held elsewhere, so openDatabase waits for the lock itself under the busy timeout (BEGIN IMMEDIATE, rolled back; a read on a read-only connection), tries again, and returns `busy` once busyTimeoutMs has passed on the clock: a short-lived failure. SQLite's wait runs past busyTimeoutMs (measured about 2x at 5 s, 2.5x to 3x at 1 s, 5x to 8x below 100 ms, on a development machine); it is not a deadline. A file it cannot use is `unusable`. On either failure the connection is closed. `:memory:`, an empty path and bad option values are bugs.
  - user_version holds the id of the last applied migration. Ids are ascending whole numbers from 1, gaps allowed, so ids only grow. Each pending migration runs with its version bump in one BEGIN IMMEDIATE transaction; a failure rolls back that one and keeps the earlier ones. With migrations pending on a frozen connection, migrate returns `frozen`; with none pending it returns current. A call inside an open transaction, an `up` that returns a promise, and an `up` that ends its own transaction are bugs and leave the version unbumped. A migration SQLite rolls back by itself is still `migration_failed`. A migration marked foreignKeysOff (a table rebuild) runs with foreign keys switched off outside its transaction, must leave PRAGMA foreign_key_check clean before its version bump or fail as `migration_failed`, and has the setting restored afterwards; on a connection with foreign keys off it runs as any other. SQL that sets PRAGMA foreign_keys inside a migration is a bug (comments and string literals are not read). So is a migration without foreignKeysOff that runs with foreign keys enforced and drops a table that another table, still there afterwards, references ON DELETE CASCADE, SET NULL or SET DEFAULT, for SQL and functions alike: migrate marks both tables of each such reference with a temp trigger that never fires, and a missing marker on the parent shows that it was dropped. The migration is rolled back.
  - The WriteGate freezes through `PRAGMA query_only`, so SQLite rejects a write that skipped check() with SQLITE_READONLY, while reads continue. A transaction already open when the gate freezes may still commit. One gate per connection.
  - On a query-only connection the outermost transaction opens BEGIN DEFERRED whatever the mode, so reads continue. A callback that returns a promise or ends its own transaction is a bug.
  - catalogSnapshot writes user_version, then tables, indexes, views and triggers, each group sorted by name, with one table column or constraint per line. Comments and whitespace are normalized; the case of the stored SQL is kept as written. SQLite's internal objects and the shadow tables of virtual tables are left out.
- **Depends on**: base, result, log; zod as a peer.
- **Injected seams**: path (a volume), Clock, and `logger?: Logger`. The WriteGate uses Clock, and openDatabase uses it too (OpenOptions.clock, only `now`) to time its wait for the switch to WAL. sqlite-kit owns no seam, so it has no contract and no `./testing` root; `./testing/database` is a fixture.
- **Conformance kit**: the package's own `test/sqlite.contract.test.ts`, run on memoryDatabase and on files from openDatabase:
  - Migrating from 0 and from a middle version works.
  - A too_new database is never touched, and a failed migration rolls back its version bump.
  - A rebuild with foreignKeysOff keeps its child rows and their enforcement.
  - An unflagged rebuild, also from a function `up` that runs the pragma, is refused with its child rows kept (in `test/migrate.test.ts`, on memoryDatabase).
  - WAL is on after open.
  - The open waits out a write lock held during the switch to WAL (a worker opens while the test holds the lock and releases it only once the open reports that it is waiting).
  - A frozen gate rejects writes, and thaw restores them.
  - The snapshot is stable.
  - busy_timeout prevents SQLITE_BUSY under a held write, with the waiting writer in a worker thread and a control case at busyTimeoutMs 0.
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
export interface InvalidSchedule { name: string; failure: CronFailure }
export interface DueSlots { due: DueSlot[]; invalid: InvalidSchedule[] }
export function dueSlots(s: readonly Schedule[], nowMs: number, o: { lookbackMs: number }): DueSlots;
export interface Ticker { stop(): Promise<void>; runNow(): Promise<{ fired: number }> }   // runNow joins a pass in flight; after stop it runs nothing
export interface TickerOptions { everyMs: number; clock: Clock; tick(nowMs: number): Promise<number>; beat?(nowMs: number): Promise<void>; logger?: Logger }
export function startTicker(o: TickerOptions): Ticker;                         // first pass at once
export const LEASE_OUTCOMES: readonly ["completed", "failed", "stopped", "interrupted"];
export type LeaseOutcome = (typeof LEASE_OUTCOMES)[number];
export interface Leased<P = Json> { id: string; tenant?: string; attempt: number; cleanupAttempts: number; payload: P; leaseUntil: number }  // tenant: fairness tag
export interface LeaseStore<P = Json> {
  claim(worker: string, limit: number, leaseMs: number): Promise<Leased<P>[]>;                 // fairness and caps live inside
  renew(worker: string, ids: readonly string[], leaseMs: number): Promise<Map<string, { stopRequested: boolean }>>; // absent = lost; never shortens a lease
  settle(worker: string, id: string, outcome: LeaseOutcome, result?: Json): Promise<boolean>;
  reapExpired(worker: string, limit: number, leaseMs: number): Promise<Leased<P>[]>;           // leases due runs to the reaper
  scheduleCleanup(worker: string, id: string, nextAt: number | null): Promise<boolean>;      // null = abandoned; false = not held
  markCleaned(worker: string, id: string): Promise<boolean>;                                 // false = not held
}
export interface JobContext { signal: AbortSignal; stopRequested(): boolean; attempt: number }
export interface CleanupContext { signal: AbortSignal }   // aborted when the reap is lost or stop's grace period ends
export interface HandleResult { outcome: Exclude<LeaseOutcome, "interrupted">; result?: Json }
export interface RunLeasesOptions<P> { store: LeaseStore<P>; worker: string; leaseMs: number; renewEveryMs: number; pollMs: number; concurrency: number;
  cleanupConcurrency?: number; callTimeoutMs?: number;   // cleanupConcurrency: beside the handlers, default ceil(concurrency / 2)
  // callTimeoutMs: default renewEveryMs, below leaseMs; bounds waits, never which answers are used
  clock: Clock; random: Random; wake?(fn: () => void): Cancel; handle(job: Leased<P>, ctx: JobContext): Promise<HandleResult>;
  onLost(job: Leased<P>): void; cleanupReaped(job: Leased<P>, ctx: CleanupContext): Promise<boolean>; cleanupBackoff: BackoffPolicy; logger?: Logger }   // cleanupReaped: true is recorded with markCleaned
export interface LeaseRunner { stop(graceMs: number): Promise<void>; readonly running: number; readonly cleaning: number }
  // running: claimed runs in hand: handlers, lost ones included, and runs whose outcome is being settled
  // cleaning: cleanupReaped calls, lost reaps' included
export function runLeases<P>(o: RunLeasesOptions<P>): LeaseRunner;
// ./testing              leaseStoreContract: Contract<LeaseStoreSubject>, describeLeaseStoreConformance(make, api, o?)
//                        LeaseStoreSubject { store: LeaseStore; enqueue(payload: Json, tenant?: string): string | Promise<string>;
//                          requestStop(id: string): void | Promise<void>; now(): number; pass(ms: number): Promise<void> }
// ./testing/lease-store  memoryLeaseStore<P = Json>(o: { clock: Pick<Clock, "now"> }): MemoryLeaseStore<P>
//                        MemoryLeaseStore<P> = LeaseStore<P> & { enqueue(p: P, tenant?: string): string; requestStop(id: string): void }   // FIFO claims, no fairness
```
  Cleanup is a persisted schedule rather than an in-process wait, so it uses backoffDelay directly instead of base `retry`. After the n-th failed cleanup, the next is due `backoffDelay(cleanupBackoff, n, random)` later, and cleanup is abandoned when that returns null: `maxAttempts` counts every cleanup call, the first included.
- **Rules**:
  - A run is held by a worker while it is claimed or reaped by that worker and `leaseUntil` is ahead. renew acts on both; settle acts only on a held claimed run; scheduleCleanup and markCleaned act only on a held reaped run and return false otherwise. A call on a run whose lease lapsed writes nothing even when nobody took the run since. renew sets the lease end to the later of the current one and leaseMs from now. Stores take the time inside the store, not from a value computed before the call. Leased.leaseUntil is on the store's clock and not read by the runner; scheduleCleanup's nextAt is on the runner's clock, so a clock skew shifts each retry by it. A database store's statement timeout bounds server time including lock waits, not the pool wait or the way back, so a call can take effect and still answer late. The pool wait is kept short by the pool's size. A timeout that also bounds opening a connection stays above what the slowest link needs, or every new connection fails. reapExpired leases runs whose lease lapsed (a claim's or an earlier reap's), runs settled `interrupted` and runs whose cleanup is due to the reaper for leaseMs, never one run to two reapers. A reap whose outcome is never recorded lapses and the run is reaped again. scheduleCleanup adds 1 to cleanupAttempts, for a new time and for null alike; markCleaned ends the run for good. Cleaned, settled and abandoned are final, and no call re-queues a run: an app that wants work retried enqueues a new run, usually from cleanupReaped.
  - The runner settles `interrupted` itself, only for runs still going when stop's grace period ends, so they are due for cleanup at once. A stop request sets `stopRequested()` and does not abort the signal. The signal aborts on a lost lease and at the end of the grace period.
  - A run is lost when renew no longer reports it or its last confirmed lease ends while its handler runs (timed from before each claim or renew call), or when no settle attempt records its outcome. A settle that throws or is unanswered within callTimeoutMs is written again, the run renewed meanwhile, for up to leaseMs after the handler returned; one that threw is retried after the shorter of pollMs and callTimeoutMs. Any attempt that answers true records it. With an attempt still unanswered when the lease ends, the runner waits callTimeoutMs more, logs `jobs.settle_unconfirmed`, frees the slot and lets that answer decide. Each run's outcome is logged once. A failed settle or record attempt and an unconfirmed settle log at warn. A lost outcome, a record no attempt got through, and a settle that stop ends without recording or confirming log at error. Every reaped run logs `jobs.reaped` at info with its attempt and cleanupAttempts. A lost run calls onLost and is never settled. A run the runner reaps while its handler still runs is cleaned up after that handler returns.
  - One claim and one reap are in flight at a time; a poll that finds one unanswered asks for nothing more of that kind and polls again once it answers. Each poll reaps up to the free cleanup slots and starts those cleanups without waiting, then claims `concurrency` minus the runs in hand; at most cleanupConcurrency cleanups run, beside the handlers, a put-off one and a lost reap's running call included. A wake or a finished run polls at once. The runner renews its reaps with its claimed runs until their outcome is recorded.
  - Every store call must settle. A claim or reap is waited for up to leaseMs, then logged `jobs.poll_failed` and asked again. A late answer is used while its leases, timed from before the call, have more than renewEveryMs left; otherwise its runs lapse unused. Store calls must therefore answer within leaseMs minus renewEveryMs. The seam cannot hand a claimed run back, so a run from an unusable claim waits out its lease and goes to cleanupReaped unstarted, where the app re-enqueues its work.
  - The first claim and the first reap ask for one run. After an answer that came too late to use, or none within leaseMs, the next call of that kind is a probe for one run, asked on a poll no sooner than `backoffDelay` of a policy from pollMs to leaseMs, doubling with each such answer in a row. The first answer in time returns that kind to full at once. A call that throws does not change the pace. `jobs.store_too_slow` and `jobs.store_in_time` are logged at warn once per change, with the answer time and the limit; a probe's `jobs.answered_late` and timeout go to debug. Below the limit slowness costs throughput only; above it nothing is handled and one run per probe goes to cleanup unstarted. `jobs.answered_late` logs `ms`, `used` and `lapsed`, when the call took longer than callTimeoutMs or left runs to lapse. A renewal unanswered at the next tick is logged as failed and the tick renews afresh; its answer still extends the lease. `jobs.renew_failed` names the leases at risk, up to 20 ids, at error when renew threw and at warn when it was unanswered. callTimeoutMs bounds how long a settle or record is waited for before it is written again, and how long stop waits.
  - A reap is lost by the rules of a claimed run: when renew no longer reports it, when its last confirmed lease ends before a renewal is confirmed (timed from before each reap or renew call, with a timer set for that moment), and when a record returns false. A lost reap logs `jobs.reap_lost` once, is no longer renewed, aborts the cleanup's signal and has nothing more recorded; the run is left to the next reaper. While renewals succeed, no other worker reaps the run; a cleanup that ignores its signal can still overlap with the next worker's, and only the holder of the reap can record an outcome. A successful cleanup is recorded with markCleaned; a put-off cleanup whose reap was lost is left to the next reaper. A run this runner reaps again after losing its reap by renewal or deadline, with cleanupAttempts unchanged since, or while its earlier call still runs, is not cleaned again: `jobs.reaped_again` is logged and the lost reap is recorded as a failed call on the backoff, so the abandon rule applies. An entry ends when this runner records an outcome or a higher cleanupAttempts shows another worker did; at most 1024 runs are remembered, oldest forgotten first; a reap answered too late to use is not counted.
  - stop(graceMs) stops claiming at once, so runs of a claim answering after stop was called are left to lapse, and waits up to graceMs for handlers and cleanups. Then it aborts and settles what is left, records cleanups still running as failed calls, and hands held-back cleanups back due at once. The cleanup's signal aborts when its reap is lost and at the end of the grace period; a cleanup still running then is recorded as a failed call. Nothing is written after it resolves, and a second call returns the same promise. It resolves at most callTimeoutMs after the grace period ends, whatever the store does; a call due after that deadline is not made. A negative graceMs rejects the returned promise with InvariantError instead of throwing, before and after a valid stop, and the runner keeps running. A cleanup record whose write failed is written again while the reap is held, until stop's write deadline; a record hanging at stop is logged once as `jobs.record_cleanup_failed` and once as `jobs.cleanup_unrecorded`.
  - The ticker runs its first pass at once, skips a pass that falls due while one runs, and beats with the clock's time after a pass that completed. dueSlots fires a slot at exactly `enabledAt`, and a zone that `isTimeZone` refuses becomes cron's `bad_zone`.
  - Malformed options are bugs and throw result's `InvariantError`, before any timer starts, a leaseMs not below 2^48, a renewEveryMs or callTimeoutMs that is not positive or not below leaseMs, and a cleanupConcurrency that is not a whole number of at least 1 included. The cleanup backoff policy, and the probe policy built from pollMs and leaseMs, are checked at start with base's `checkBackoffPolicy`, so base's own rules apply.
- **Depends on**: base, result (./invariant only), cron, log; contract-kit for ./testing only.
- **Injected seams**: LeaseStore, tick and beat (the app's schedule source and idempotent insert), wake (a pg-kit listener channel or an in-process hint), Clock, Random, and `logger?: Logger`.
- **Conformance kit**:
  - `leaseStoreContract`:
    - 12 concurrent claimers on a barrier never share an id;
    - a claim increments attempt;
    - a claim takes at most its limit and only queued runs;
    - a claim never takes a run due for cleanup (interrupted, rescheduled or lapsed);
    - renew returns only rows still held and reports stopRequested;
    - a renew never shortens a lease;
    - a settle after the worker's own claim lapsed returns false and writes nothing;
    - markCleaned after the reaper's own reap lapsed returns false and writes nothing;
    - scheduleCleanup after the reaper's own reap lapsed returns false and writes nothing;
    - a lapsed lease is reaped once, and the old worker's settle returns false;
    - the holder settles once, and a settled run is never reaped;
    - an interrupted settle is due for cleanup at once;
    - a reap leases the run to the reaper, renew extends it, settle refuses it and only the reaper records;
    - concurrent reapers on a barrier never share a run;
    - a reap whose outcome is never recorded is reaped again once it lapses, and the late reaper's records return false;
    - a cleaned run is never reaped again;
    - reapExpired takes at most its limit;
    - scheduleCleanup hides a row until nextAt, and null abandons it.
  - The subject's `now()` is the time the store's calls take as now, and `pass(ms)` moves it on by exactly ms and resolves once every later call sees it. A database-backed store runs the kit with an injectable now for the store under test, such as a one-row table per case, which `pass` updates.
  - Runner, ticker and dueSlots tests on base's fake clock:
    - a lost lease aborts the signal;
    - a run whose renewals fail is given up when its last confirmed lease ends;
    - a settle that throws is retried for leaseMs, then counts as lost; a settle refused during a lock is retried and lands, the run renewed past its first lease; a settle that took effect but answers late is never reported lost;
    - wake polls at once;
    - the grace period and the concurrency limit hold, and stop ends early once the last run settles;
    - the cleanup schedule follows the backoff and stops once maxAttempts cleanup calls have been made;
    - a successful cleanup is recorded with markCleaned;
    - a run whose reaper died is cleaned once its reap lapses;
    - a reap is renewed while its cleanup runs, so no second worker cleans it while renewals succeed;
    - a reap whose renewals throw or hang is given up at its deadline: the signal aborts, `jobs.reap_lost` is logged once with `deadline` and nothing is recorded;
    - a second runner starts cleaning only after the first was told to stop;
    - stop with a negative grace rejects, before and after a valid stop;
    - stop resolves callTimeoutMs after its grace period when a record or settle never answers, and a record that hangs at stop is logged once;
    - one unanswered renewal counts as failed at the next tick and renewal continues;
    - a hung claim is waited for one lease with no other claim meanwhile; a late claim or reap is used while more than renewEveryMs of its lease is left, and never handled with less; renewals answering after the next tick keep the run;
    - claims and reaps answering too late are paced as one-run probes on the growing backoff, the state change logged once each way, and full asking returns at once after an answer in time; the first claim asks for one run;
    - a retried settle refused after the first attempt took effect logs one outcome; failed attempts log at warn and lost outcomes at error; a failed renewal names the runs at risk; a reaped run logs at info;
    - claims run beside a slow cleanup, and cleanups are capped by cleanupConcurrency;
    - a reap lost to failing renewals and reaped again is counted as a failed call until abandoned, also when a cleanup holds the only slot for longer than a lease;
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

- **What it is**: The wire, the serve loop, the browser follower and cross-process ingest for an event-log. It has a closed, versioned message schema. The server sends hello, then replay snapshots, then caughtUp, then live frames that were buffered behind the replay. It serves web-standard SSE and multiplexed WebSocket subscriptions behind one authorize. `./client` runs event-log's `step()` with base backoff and exposes `createLogFeed`, the implementation of event-log/feed's `LogFeed`. `./ingest` is a numbered-batch push client and its handler. All subpaths are neutral: they use Request, Response, FetchLike and WebSocketLike. SSE framing lives in one self-contained module, ready to move to base when a second package parses event streams.
- **Public surface**:
```ts
export const WIRE_VERSION = 1; export const MIN_WIRE_VERSION = 1;          // a follower below MIN gets hello, then closed wire_unsupported
export const RESET_REASONS: readonly ["behind", "ahead", "pruned", "epoch"]; export type ResetReason = (typeof RESET_REASONS)[number];
export const CLOSE_REASONS: readonly ["unauthorized", "forbidden", "gone", "bad_cursor", "bad_scope", "unavailable", "revoked", "wire_unsupported"];
  // unauthorized: credentials missing or expired, refresh and follow again from the cursor; bad_scope: a scope no log store can hold
export type CloseReason = (typeof CLOSE_REASONS)[number];
export type From = Cursor | "head" | null;                       // null = hold nothing; "head" = live only after a window() load
export type ResetMessage = { t: "reset"; reason: ResetReason; cursor: Cursor; replay: "full" | "none" };
export type ServerMessage<B = TypedBody> = { t: "hello"; wire: number } | { t: "replay"; epoch: string; changes: Change<B>[] }
  | { t: "caughtUp"; cursor: Cursor } | ({ t: "live" } & Frame<B>) | { t: "ephemeral"; body: B } | ResetMessage | { t: "closed"; reason: CloseReason };
export type ClientMessage = { t: "subscribe"; sub: string; scope: string; from: From; wire: number; options?: Json } | { t: "unsubscribe"; sub: string };
export const MAX_SUB_LENGTH = 256;   // the longest sub a server answers, in UTF-16 code units
export const ServerMessageSchema: z.ZodType<ServerMessage>; export const ClientMessageSchema: z.ZodType<ClientMessage>;   // bodies checked for { type } only
export const StreamFailures: Failures<{ bad_cursor: {}; bad_scope: {}; unauthorized: {}; forbidden: {}; gone: {}; body_too_large: {}; malformed_json: {};
  invalid_body: { field?: string }; wire_unsupported: {}; unavailable: {} }>;
export type StreamFailure = FailureOf<typeof StreamFailures>;
// ./server
export type Authorize = (a: { scope: string; options?: Json; request?: Request }) => Promise<Result<void, StreamFailure>>;
export interface ServeOptions { maxReplay: number; replayPage: { limit: number; maxBytes: number }; keepAliveMs: number; writeTimeoutMs: number;
  clock: Clock; authorize: Authorize; revalidate?(): Promise<boolean>; logger?: Logger }
export interface ServeSink { send(m: ServerMessage): Promise<void>; close(): void; abort?(): void; ping?(): Promise<void> }   // send resolves once taken; ping: a keep-alive without a message
  // abort: ends at once, discarding what was not taken, after a write timeout or a failed send; sseResponse errors its body so the server drops the connection
export interface Serving { readonly done: Promise<void>; stop(): void }
export function serveScope(log: EventLog, scope: string, from: From, sink: ServeSink, o: ServeOptions): Serving;
export function sseResponse(o: ServeOptions & { log: EventLog; scope: string; request: Request }): Promise<Response>;
export interface WsSubscriptions { handle(raw: unknown): boolean; close(): void }   // handle: false for a frame of another channel
export function createWsSubscriptions(o: ServeOptions & { log: EventLog; send(text: string): void | Promise<void>; maxSubscriptions: number }): WsSubscriptions;
  // send may resolve once the socket took the text
// ./client
export type ConnectionEnd = { reason: "dropped" } | { reason: "refused"; close: CloseReason; status?: number };
export interface Connection { onMessage(fn: (m: ServerMessage) => void): void; onEnd(fn: (e: ConnectionEnd) => void): void; close(): void }   // onEnd: once, never after close()
export interface LogTransport { open(scope: string, from: From): Connection }
export function sseTransport(o: { url(scope: string, from: From): string; fetch: FetchLike; headers?(): Record<string, string> }): LogTransport;
export function wsTransport(o: { socket(): WebSocketLike | undefined; ids: IdSource; options?: Json }): LogTransport;   // frames tagged { ch: "log", sub }
export const FOLLOW_PHASES: readonly ["connecting", "replaying", "live", "backing_off", "closed"]; export type FollowPhase = (typeof FOLLOW_PHASES)[number];
export interface FollowOptions<B extends TypedBody> { transport: LogTransport; scope: string; from: From; backoff: BackoffPolicy; clock: Clock; random: Random;
  onChanges(c: Change<B>[]): void; onEphemeral?(b: B): void; onReset(r: ResetMessage | { t: "consumer" }): void | Promise<void>;
  onCaughtUp?(c: Cursor): void; onPhase?(p: FollowPhase): void; onClosed?(r: CloseReason): void; logger?: Logger }
export interface Follower { readonly cursor: Cursor | null; readonly phase: FollowPhase; close(): void }
export function follow<B extends TypedBody>(o: FollowOptions<B>): Follower;
export function minCursor(heads: readonly Cursor[]): Cursor | null;   // null when empty or the epochs differ
export interface LogFeedOptions<B extends TypedBody> extends Omit<FollowOptions<B>, "onChanges" | "onReset" | "onPhase" | "onEphemeral"> { maxHeldRows?: number }
export const DEFAULT_MAX_HELD_ROWS = 10_000;
export function createLogFeed<B extends TypedBody>(o: LogFeedOptions<B>): LogFeed<B>;
// ./ingest
export type IngestItem<B> = { write: Write<B> } | { publish: B };
export interface IngestBatch<B = TypedBody> { producerId: string; batch: number; items: IngestItem<B>[] }   // the POST body
export const MAX_INGEST_NAME_BYTES = 1024;   // event-log's MAX_NAME_BYTES
export const IngestBatchSchema: z.ZodType<IngestBatch>;   // strict; producerId and keys follow event-log's name rule (nameProblem); no U+0000 or lone surrogate in an extend field or a written body; batch a whole number from 1
export interface IngestAccepted { status: "landed" | "duplicate" }           // the 200 body
export const DROP_REASONS: readonly ["overflow", "refused", "duplicate", "gone", "stopped"]; export type DropReason = (typeof DROP_REASONS)[number];
export interface PusherOptions { url: string; scope: string; producerId: string; fetch: FetchLike; headers?(): Record<string, string>; clock: Clock; random: Random;
  backoff: BackoffPolicy; batchMs: number; quietMs: number; maxBatchBytes: number; maxBufferBytes: number; onDropped?(n: number, why: DropReason): void; logger?: Logger }
export interface Pusher<B> { push(i: IngestItem<B>): void; flush(): Promise<void>; stop(): Promise<void> }
export function createPusher<B>(o: PusherOptions): Pusher<B>;
export type AuthorizeProducer = (a: { scope: string; producerId: string; request: Request }) => Promise<Result<void, StreamFailure>>;
export interface IngestOptions { log: EventLog; scope: string; request: Request; authorize: Authorize; authorizeProducer: AuthorizeProducer;
  versionOf(body: TypedBody): number; checkBody?(body: TypedBody): BodyProblem | undefined; maxBodyBytes: number; logger?: Logger }
export interface BodyProblem { path: readonly (string | number)[]; message: string }
export function ingestResponse(o: IngestOptions): Promise<Response>;
// ./testing            interface TransportUnderTest extends LogTransport { dropAll(): void }
//                      type TransportFactory = (log: EventLog, serve: ServeOptions) => Promise<TransportUnderTest>
//                      transportContract, followContract: Contract<TransportFactory>; describeTransportConformance(make, api, o?); describeFollowConformance(make, api, o?)
// ./testing/transport  memoryTransport(log: EventLog, serve: ServeOptions): MemoryTransport   // the in-process fake over serveScope
//                      MemoryTransport = LogTransport & { readonly openConnections: number; dropAll(): void }
```
- **Rules**:
  - A reset happens when the epoch differs, the cursor is past the head, the cursor is below the floor, or the cursor is more than maxReplay behind. The replay is full only when `head.size <= maxReplay`; after a reset with replay none, caughtUp at the head follows at once, and after a full one the replay starts from nothing. A follower from nothing on a scope larger than maxReplay is reset as `behind` with replay none. 'head' gets caughtUp at once. The serve loop subscribes to the hub before it reads; live frames that land during the replay wait in the hub's queue (so maxQueued bounds them) and are sent after caughtUp, trimmed to what follows it.
  - Replay pages carry no `from` and no SSE id. caughtUp and live frames carry `<epoch>.<head>` as the SSE id. The SSE follower sends a cursor as `Last-Event-ID`, 'head' as `?from=head` and its wire as `?wire=`; a malformed id or `from` is 400 bad_cursor, never 'from nothing'. A follower below MIN_WIRE_VERSION gets hello, then closed wire_unsupported. hello names the lower of the follower's wire and WIRE_VERSION; a follower accepts any hello at or below its own and ends as wire_unsupported above it. sseTransport's url may be relative; only its query changes. The request's abort signal ends the serve loop.
  - SSE responses send `retry: 3000`, no-cache, no-transform and `X-Accel-Buffering: no`.
  - Every non-200 HTTP body is the result/http ErrorBody, through an http-guard ErrorCatalog: 400 bad_scope, bad_cursor, malformed_json, invalid_body and wire_unsupported, 401 unauthorized, 403 forbidden, 410 gone, 413 body_too_large, and 503 unavailable when authorize, the head read or the store throws. The kinds log-stream shares with http-guard carry http-guard's names and take their status from `HTTP_STATUS`; bad_scope, bad_cursor, wire_unsupported and gone are log-stream's own. 400 wire_unsupported answers an app's authorize that refuses the follower's wire; a wire below MIN_WIRE_VERSION is refused in-band (hello, then closed wire_unsupported). A scope no log store can hold (event-log's nameProblem) is refused as bad_scope before authorize runs, on SSE and ingest with 400 and on WebSocket and serveScope with hello, then closed bad_scope; left to the store it would throw and answer 503, which pushers and followers retry as an outage.
  - revalidate runs on every keep-alive, on SSE with a comment line. A false result, or a throw, closes the stream as `revoked`. A send not taken within writeTimeoutMs ends the stream; a sink with abort is aborted rather than closed, so a stalled SSE reader's connection is dropped instead of held until it drains. On WebSocket the write timeout applies when the app's send resolves once the socket took the text; a send that returns nothing leaves backpressure to the app.
  - `StreamFailures` declares its own `unauthorized` and `forbidden` kinds, because auth is a later-wave adapter; the app composes `Authorize` from auth's `authenticate`. serveScope authorizes the scope itself; a refusal closes the stream before anything is read, as unauthorized for an unauthorized refusal and as forbidden otherwise. sseTransport maps 401 to unauthorized and 403 to forbidden. WebSocket subscriptions are authorized one by one with their options; a subscribe past maxSubscriptions or a malformed one that names its sub is closed unavailable, one whose only fault is a malformed `from` is closed bad_cursor (as SSE answers 400), and a sub over MAX_SUB_LENGTH is not answered. WebSocket subscriptions count toward maxSubscriptions until their authorize or store read returned, even after an unsubscribe.
  - `createLogFeed` starts `follow()` on its first subscriber, stops it when the last one leaves, and maps delivered changes through `changesToRows`. It maps the phases connecting, backing_off and closed to `offline`, and the reset callback to `onReset({ replay })`: a server reset's replay, `full` for a consumer reset or the feed starting over. Every subscriber sees the same rows: it holds the rows delivered since the last reset, up to `maxHeldRows`, and hands them to a late subscriber after the current phase; past that bound a late subscriber starts the follower over and every subscriber gets `onReset`. It isolates a subscriber whose handler throws, and starts a new follower on the next subscribe once the last one ended for good, after `onReset` to the subscribers still there.
  - The ingest handler lands each batch with `createSink(log, scope).apply(ops, { producer })`, writes as their `Write` ops and pushed ephemerals as `publish` ops, so hooks and publish order hold and a retried batch of ephemerals only publishes once. It checks the scope (bad_scope), then authorize, then the size cap (Content-Length and the streamed bytes), JSON and the batch schema, all three through http-guard's `readJson` (its invalid_body field is the path of the first issue), then authorizeProducer (the caller must own the producerId, or it could claim another producer's batch numbers), then every write's type with event-log's `checkWriteBody` and the store's versionOf, then event-log's `planWrites` over the batch with nothing stored, then the app's optional `checkBody` on every body, writes and ephemerals (each 400 invalid_body, checkBody's with the path inside the body, before anything is published; 503 when checkBody throws). The batch schema also refuses text no store can hold (U+0000, lone surrogates) in a key, producerId, extend field or written body, and keys or producerIds over 1024 UTF-8 bytes. It answers 200 for landed or duplicate, 410 for a dropped scope, and 503 unavailable when authorize or the store throws; an extend of a stored entry whose field holds no text is the one caller fault still answered 503.
  - Ephemerals reach only the followers served by the process that took the ingest POST (event-log's publish is in-process); a load-balanced deployment routes a scope's ingest and streams to one instance or makes what every follower must see a write. Live followers on different server instances agree on each key's latest value and order, not on which seqs they saw (a hub behind catches up with a collapsed read).
  - The serve loop handles every `SubscriberCloseReason` the hub gives: `gone` closes the stream as gone; `reset`, `dropped` and `failed` close it as unavailable, and the follower reconnects. follow() drops every message from a connection that was closed or replaced before it feeds step(), because the reader cannot tell connections apart. unauthorized, forbidden, gone, bad_cursor, bad_scope, revoked and wire_unsupported end a follower; onPhase reports every phase, connecting first; unavailable and a drop reconnect. A consumer callback that throws ends it as unavailable. 'head' is sent again until a cursor is held. Ephemerals are delivered only while live.
  - `follow()` reconnects through base `retry` under `backoff`. A connection that reached live starts a fresh count after one first-attempt delay; a gap resubscribes at once, never twice in a row. A transport whose open throws counts as a drop. The pusher sends each batch through base `retry`, keeps one POST in flight and reuses the batch number on retry: network failures, 401 and 403 (with headers() asked again), 408, 429 and 5xx are retried with Retry-After, 410 stops it, any other refusal drops that batch through onDropped as refused, and a batch whose first POST is answered duplicate (another pusher already used the producerId) as duplicate. A batch whose retries are spent stays first with its number; each further round waits the policy's next delay past maxAttempts, capped at maxMs, and an answered batch resets the wait. A batch lands its writes as one frame and then its ephemerals, except ephemerals pushed before its first write. stop() reports whatever is still unsent as stopped, writes included. Past maxBufferBytes it drops the oldest ephemerals and never drops writes. After quietMs without a POST it sends an empty batch. producerId is unique per pusher instance, because batches start at 1.
  - Malformed options are bugs and throw result's InvariantError (the SSE encoder, which imports nothing of keel, keeps RangeError): a maxReplay, replayPage, keepAliveMs or writeTimeoutMs out of range, a maxSubscriptions that is not a whole number from 1, a maxHeldRows that is not a whole number from 0, a pusher size that is not finite and from 0 or a quietMs that is not positive, and a maxBodyBytes that is not a whole number from 0.
- **Depends on**: event-log (root, ./reader, ./feed; ./testing in its tests), http-guard (root: `defineErrorCatalog`, `HTTP_STATUS`, `readJson`), base, result, log; zod as a peer; contract-kit for ./testing only.
- **Injected seams**: LogTransport (owned seam `transport`; fake `memoryTransport` in ./testing/transport), WebSocketLike (the app's socket, from base), FetchLike, Authorize, AuthorizeProducer and revalidate (supplied by the app, typically from auth's `authenticate`), versionOf (the store's), Clock, Random, IdSource, and `logger?: Logger`.
- **Conformance kit**:
  - `transportContract` runs the same cases on every LogTransport (the in-process fake, SSE over base's fake fetch, SSE re-chunked to single bytes, and WebSocket over base's fake socket), over a memory store and base's fake clock. The factory returns the client end with `dropAll()`. Cases:
    - hello first, then one caughtUp, with authorize asked about the scope opened;
    - resuming from a cursor;
    - each reset reason with full or none decided by size, and a follower from nothing above maxReplay reset as behind;
    - live frames buffered behind a held replay;
    - 'head' gives an immediate caughtUp;
    - a false revalidate closes it as revoked and the connection then ends once;
    - a dropped connection ends once as dropped with nothing after it;
    - a drop closes it as gone, and a dropped scope is refused as gone;
    - an authorize refusal closes as unauthorized or forbidden, as it was refused, before anything is read;
    - two subscriptions stay apart, each authorized once;
    - an ephemeral reaches a live follower;
    - nothing after close.
  - `followContract` runs follow() and createLogFeed over the same factories: extend text survives a drop mid-stream with no doubled text, including through createLogFeed rows; a drop after live waits one backoff delay and resumes from its cursor; a reset scope reconnects after one delay and onReset is awaited before the new epoch.
  - Unit cases of the server ends, which need HTTP or a stalled socket: each error status carries an ErrorBody, 503 included; an old wire value is closed with wire_unsupported on SSE and WebSocket, and hello names the lower wire; the write timeout ends the stream, on a stalled sink and on a WebSocket send not taken; a client cancel or a request abort releases the subscription and timers; the hub's dropped and reset closes; the WebSocket subscription limit, counting stopped subscriptions still in flight.
  - Unit cases of the client, which need a scripted server: the backoff schedule; a server that closes right after caughtUp is reconnected to after a delay; one resubscribe per gap with the replaced connection ignored; onReset is awaited; 'head' is kept until a cursor is held; the WebSocket transport multiplexes two scopes.
  - `logFeedContract` from event-log runs against `createLogFeed` over the memory store and the SSE transport, on base's fake clock.
  - Ingest cases: a retried batch lands once and publishes its ephemerals once; one POST is in flight; an overflow drops ephemerals only; 410 after a drop; Retry-After; 401 and 403 retried; stop() reports what it leaves unsent; every handler refusal in order, text no store can hold and writes event-log's writer rules refuse included, each dropped by the pusher as refused with the writes behind it landing; later spent rounds backing off; a producerId the caller does not own; 503 for a failing store.
- **Lineage**:
  - nestfinder `apps/api/src/routes/events.ts`, `packages/sdk/src/client-events.ts`, `apps/agent/src/event-push.ts`, `apps/api/src/agent/turns.ts:261-283`: keeps the 10 s write timeout, revalidation on ping, replay test seams, and numbered push batches. Fixes untyped 'app-event' frames, a reset that carried only the head, an ignored bad id, and dedupe stored on the turn row.
  - mobile-code `web/src/store/session-model/projection.ts`, `server/src/transcripts/session-model-http.ts`, `shared/src/session-model.ts`: keeps replaying until caughtUp, min-of-heads on a cold open, socket multiplexing, and per-subscription options. Fixes addressing by machine, backend, session and agent, which becomes a scope plus opaque options.
- **Not included**:
  - A native EventSource transport, because it reconnects with a stale Last-Event-ID and cannot set headers.
  - Several scopes on one SSE connection, because WebSocket covers multiplexing.
  - Its own socket type, because base owns WebSocketLike.

### event-log-postgres

- **What it is**: The event-log store and wakeups on Postgres. The head row, the producers table and the entries live in tables the app names. `writeInTx` joins the caller's transaction, and `pgLogStore` opens its own. Both send `pg_notify` with `{scope, seq}` at commit when the write took seqs; resetScope and dropScope send `{scope, seq: 0, reset: true}`. Wakeups ride pg-kit's listener on the CloudNativePG -rw service. Reads run inside the app's RLS scope under repeatable read. The `at` column is timestamptz and is converted to epoch ms at the adapter. The package is node.
- **Public surface**:
```ts
export interface PgLogNames { schema: string; entries: string; heads: string; producers: string; channel: string }
  // app-chosen; pg-kit identifiers, quoted in SQL; entries <= 53 bytes, heads and producers <= 57, three different tables
/** heads(scope pk, epoch, seq, floor, size, gone_at); entries(scope, seq, pos, key, rev, field, at, v, body jsonb, removed, type generated),
 *  pk (scope, seq), unique (scope, key) where key is not null, index (scope, pos); producers(scope, producer, last_batch, seen_at).
 *  Optional RLS: ENABLE and FORCE on all three, one policy per table for the roles: scope = current_setting(setting, true). */
export function logMigration(n: PgLogNames, o: { id: string; rls?: { setting: string; roles: readonly string[] } }): Migration;
/** Locks the scope's head row, lands the batch through planWrites, and sets seq, size, the producer batch and pg_notify in one
 *  statement (commit order = seq order). Never begins, commits or rolls back. Call last in a short READ COMMITTED transaction,
 *  after sink.prepare(); hand the outcome to sink.announce() after commit. */
export function writeInTx<B extends TypedBody>(tx: Queryable, n: PgLogNames, cfg: StoreConfig<B>, scope: string,
  writes: readonly Write<B>[], o?: WriteOptions): Promise<WriteOutcome<B>>;
export interface PgLogStoreOptions<B> extends StoreConfig<B> { names: PgLogNames; logger?: Logger;
  runInScope<T>(scope: string, mode: "read" | "write", fn: (tx: Queryable) => Promise<T>): Promise<T>;   // read: REPEATABLE READ READ ONLY; write: READ COMMITTED
  rls?: { setting: string } }   // when given, every call checks that the transaction's setting equals the scope and throws InvariantError otherwise
export function pgLogStore<B extends TypedBody>(o: PgLogStoreOptions<B>): LogStore<B>;
export interface LogNotice { scope: string; seq: number; reset?: true }   // the payload, as JSON
export function pgWakeups(o: { listener: Listener; channel: string }): Wakeups;   // a reset notice wakes with Number.MAX_SAFE_INTEGER
export function pruneAll(q: Queryable, n: PgLogNames, o: { olderThanMs: number; batch: number }): Promise<{ removed: number; scopes: number }>;
export function readHead(q: Queryable, n: PgLogNames, scope: string): Promise<Head>;   // inside an app snapshot; entries may be queried by type
```
  The app registers pruneAll as a lifecycle.every task. It also removes producer rows idle longer than `olderThanMs`, so producer ids must be unique per run.
  The writer rules are event-log's planWrites, and pages and producer batches use event-log's `takePage`, `checkPageLimits`, `checkProducer` and `isDuplicateBatch`; checkProducer also checks the producer id as a name. A head row the database refuses (42501: the policy or a missing grant) throws InvariantError with that cause, with or without `rls`. The head row is locked first (`for update`), then the producer and the batch's keys are read in statements of their own, so a batch cannot land twice under READ COMMITTED. A pure extend, which becomes a delta, is stored by concatenating the new text onto the stored field in SQL, so the growing value is never sent back. An empty batch with a producer records the producer's batch and takes no seq and sends no notification. A scope never written reads empty at seq 0 with an epoch derived from the cluster's system identifier (`pg_control_system()`), the database's oid, the heads table's oid, its storage file and the scope; its first write creates the head row with that epoch, so every reader and writer agrees on it. A new cluster, a database copied from another as its template, a recreated table or a TRUNCATE gives every scope a new epoch, so old cursors read as a reset. The table's oid and storage file alone repeat across fresh clusters that ran the same migrations. Head rows are never deleted: resetScope empties a scope, dropScope retires it, TRUNCATE wipes the log. resetScope draws a new epoch from newEpoch, or from `randomEpoch` over base's system random. pgWakeups registers on the app's Listener and never starts or stops it; the app starts the hub before the Listener, because pg-kit's Listener LISTENs without waiting on a channel added after its start.
  A scope, a key and a producer id follow event-log's name rule (`checkName`, at most MAX_NAME_BYTES = 1024 bytes in UTF-8), which this store's limits set: each is a btree key column and Postgres refuses an index row over 2704 bytes; this also keeps every notification under 8000 bytes. Names and every body string, property names and an extend's field included, may not hold U+0000 or a lone surrogate, which Postgres text and jsonb cannot hold. Read and prune bounds are whole numbers, times and ages finite. Each is refused with InvariantError before any SQL runs, through event-log's shared checks (`checkScope`, `checkName`, `checkWrites`, `checkWhole`, `checkFinite`). Every app-given name is quoted in SQL.
  prune and pruneAll keep each pruned key's rev, pos and removed flag, which event-log's `PrunedKey` names, in the key's entries row with its body set to null and `removed` set for a tombstone; reads, windows and `size` skip such rows. writeInTx and pgLogStore continue a pruned key from it, as event-log's prune seed scenario requires. prune and pruneAll lock the head rows first and change floor and size only by the rows they removed. pruneAll prunes `batch` scopes per statement and measures age against the database clock, read once per call, so the store's injected clock and the database must agree; under RLS it runs as a role that bypasses it. logMigration builds its Migration through pg-kit's `defineMigration`.
  The hub defers a wake only for writes made through itself. A NOTIFY that reaches the hub before a transactional writer's `announce` makes it re-read, so subscribers get that write's extend as an entry instead of a delta: correct, but coarser.
- **Depends on**: event-log, pg-kit (root, ./migrate, ./listen), base, result, log; pg and `@types/pg` (^8) as peers, because the declarations reach pg's types and pg ships none; pg-test and contract-kit as dev dependencies.
- **Injected seams**: runInScope (the app's RLS transaction), PgLogNames, Listener, StoreConfig.versionOf and newEpoch, and `logger?: Logger`. The package owns no seam and has no `./testing`.
- **Conformance kit**: runs event-log's reader, store and hub contracts with vitestApi against pg-test clones, as the RLS-held login role. Postgres cases:
  - writeInTx rolls back with the caller, leaving no seq, producer batch or notify;
  - writeInTx works through fromDrizzle and fromKysely;
  - announce fans out before the NOTIFY arrives, and the later wake is a no-op;
  - barrier writers commit in seq order;
  - extend concatenates in SQL;
  - RLS hides other scopes and refuses writes to them, and FORCE holds the table owner; the store also runs on tables without RLS;
  - a listener backend kill causes a re-read with nothing missed;
  - pruneAll raises floors, keeps pruned keys' rev and pos, and drops idle producers;
  - resetScope and dropScope take newEpoch and log their events; a TRUNCATE gives new epochs; names at the byte limit and reserved-word table names work; text and numbers Postgres cannot take are refused before any SQL;
  - the migration's SQL for the fixture names, committed as `test/fixtures/log-migration.sql` and held equal to logMigration's output, passes Squawk in ci-workflows' node-gate (in a transaction; the runner sets lock_timeout and statement_timeout).
- **Lineage**:
  - mobile-code `transcript-store/src/session-model-store.ts`: keeps the counter on the scope row, revision and position beside the seq, and 'changed' decided in SQL. Product columns become generic.
  - nestfinder `packages/db/src/events.ts`, migration `20261019191034_chat_log`, `turns.ts` last_batch: keeps RLS on the log and batch dedupe. Moves last_batch to the producers table.
- **Not included**: logical replication or WAL fan-out, because NOTIFY suffices at the rates seen and the measurement sets the limit. Its own LISTEN connection.

### pg-test

The optional `keel-pg-run` command supplies a local server around a foreground test command. Compatible pools share one retained Docker container per image and maintenance database. The harness keeps ownership of database isolation. A FIFO file lock serializes transitions, proc holder records protect the running commands, and a detached monitor checks the last release after its command leaves. A full ID, label, pinned image and matching start timestamp are required to stop. External servers, volumes and manually restarted containers are outside teardown. See the [local server example](../../packages/pg-test/README.md#share-a-local-test-server).


- **What it is**: The real-Postgres test harness for vitest. A globalSetup factory provisions Postgres from a given URL or a digest-pinned container. It caches a migrated template by fingerprint, clones it per pool slot, resets between files, sweeps stale clones and refuses non-local hosts. `./drift` holds the catalog snapshot (with plane schemas folded under one name), RLS coverage and invalid-index checks. The gate uses guards/snapshot compareSnapshot, which CI refuses to update. pg-kit's own real-engine cases live in this package's suite.
- **Public surface**:
```ts
import type { SnapshotFailure } from "guards/snapshot";
export const POSTGRES_TEST_IMAGE: string;    // "postgres:17@sha256:97fb53376be3e4fb1a8a61421daa69dcc3bf2fa39bda3259f5245f9a455af1a9", PostgreSQL 17.12
export const PG_TEST_URL_ENV = "KEEL_PG_TEST_URL";   // read by setup files, never by the library
export interface DockerRunOptions { env?: Readonly<Record<string, string>> }   // laid over the runner's environment, this call only
export interface DockerRunner { run(args: readonly string[], o?: DockerRunOptions): Promise<{ code: number; stdout: string; stderr: string }> }   // 127: docker cannot start
  // run starts its command before it returns, in a process that outlives the caller
export const DOCKER_TIMEOUT_MS = 300_000;
export function dockerRunner(o?: { exec?: Exec; clock?: Clock; timeoutMs?: number }): DockerRunner;   // proc boundedExec
export interface HarnessOptions { prefix: string /* identifier, <= 32 bytes, not pg_ */;
  provision: { url?: string; container?: { image: string /* name@sha256 */; label: string /* key or key=value, this project's own */;
    labels?: Readonly<Record<string, string>> /* put on the container, never read */; docker?: DockerRunner } };   // url wins
  allowRemote: boolean; roles?: readonly RoleSpec[]; grants?: readonly GrantSpec[]; migrate(url: string): Promise<void>;
  fingerprint: readonly URL[]; staleAfterMs: number; serverSettings?: Readonly<Record<string, string>>;
  maxConnectionsBudget?: { workers: number; poolMax: number }; clock?: Clock; random?: Random }
export const HostFailures: Failures<{ remote_host: { host: string } }> = defineFailures({ remote_host: z.object({ host: z.string() }) });
export type HostFailure = FailureOf<typeof HostFailures>;
export function assertLocalHost(url: string, allowRemote: boolean): Result<void, HostFailure>;   // the host pg would connect to
export interface HarnessContext { adminUrl: string; prefix: string; salt: string; template: string; fingerprint: string;
  poolMax: number; roles: { name: string; password: string }[]; seeds: Seeds }   // provided as "keelPgTest"; Seeds is internal
export function createGlobalSetup(o: HarnessOptions): (project: Pick<TestProject, "provide">) => Promise<() => Promise<void>>;  // no server => setup fails
export const DEFAULT_POOL_MAX = 4;
export interface TestDatabase { url: string; urlAs(role: string): string; pool(o?: { role?: string; max?: number; searchPath?: readonly string[] }): pg.Pool; close(): Promise<void> }
export type ResetSchemas = readonly string[] | { prefix: string };
export type ResetOption = { schemas: ResetSchemas; reseed: boolean } | "none";
export function testDatabase(o: { reset: ResetOption }): Promise<TestDatabase>;
export function barrier(parties: number): { arrive(): Promise<void> };   // a party holding a connection while it waits needs its own: size the pool with pool({ max: parties })
export function locksHeld(q: Queryable, o: { database: string; lockKey?: bigint }): Promise<number>;
// ./drift
export type SnapshotSchemas = readonly string[] | { prefix: string; as: string };
export function catalogSnapshot(q: Queryable, o: { schemas: SnapshotSchemas; normalize?(line: string): string }): Promise<string>;
export function checkCatalog(q: Queryable, o: { schemas: SnapshotSchemas; file: URL; normalize?(line: string): string }): Promise<Result<{ written: boolean }, SnapshotFailure>>; // compareSnapshot
export function rlsCoverage(q: Queryable, o: { schemas: readonly string[]; exempt: readonly string[] }): Promise<{ missing: string[]; staleExemptions: string[] }>;
export { invalidIndexes } from "pg-kit/migrate";   // re-exported; pg-kit owns the query
// ./testing
export interface DockerRunnerSubject { runner: DockerRunner; withoutDocker: DockerRunner }
export const dockerRunnerContract: Contract<DockerRunnerSubject>;
export function describeDockerRunnerConformance(make: () => DockerRunnerSubject | Promise<DockerRunnerSubject>, api: TestApi, o?: RunOptions): void;
export const DOCKER_RUNNER_CONTRACT_SCRIPT: string;   // sh script answering the cases as `docker`, for a real runner
export const DOCKER_RUNNER_CONTRACT_FIXTURES: Readonly<Record<string, DockerReplySource>>;   // the same answers for the fake
// ./testing/docker-runner
export interface DockerReply { code?: number; stdout?: string; stderr?: string }
export interface DockerCall { args: readonly string[]; env: Readonly<Record<string, string>> }
export type DockerReplySource = DockerReply | ((call: DockerCall) => DockerReply);
export type FakeDockerRunner = DockerRunner & { calls: readonly DockerCall[]; set(subcommand: string, reply: DockerReplySource): void };
export function fakeDockerRunner(replies?: Readonly<Record<string, DockerReplySource>>): FakeDockerRunner;   // by subcommand; unscripted: 127
```
- **Rules**:
  - The host check runs first and reads the host as pg will (`?host=`, socket paths, an empty host falling back to PGHOST). Allowed: a socket path, or loopback as http-guard's `isLoopbackHost` reads it with `subdomains: false`: `*.localhost` names and a trailing dot (`localhost.`) are refused, because pg hands names to the system resolver, where a fully qualified name can be answered by DNS; of names only the bare `localhost` passes. Everything else is `remote_host` unless `allowRemote`.
  - Role and clone URLs carry the user, password and database where pg reads them, whatever the admin URL's form (userinfo and path, `?user=`/`?password=` without a host, `?db=` on `socket:`); query parameters that would override them are removed.
  - The container runs the pinned image with a label and its start time, a random password, port 5432 on 127.0.0.1 at a port Docker picks, tmpfs over every volume the image declares, and `-c fsync=off -c full_page_writes=off` (not synchronous_commit), `max_connections` sized to the budget, then `serverSettings`, which win. The password reaches docker through its environment, never its arguments; `docker inspect` shows it while the container lives (one run, loopback only). No `--rm`: a container that exits before Postgres answers fails setup at once with its last log lines, and stop() removes it. The container also carries an owner label (a digest of the host name and the setup process's pid) and any extra `labels`. Before a start the reaper removes containers with the label that are older than `staleAfterMs`, or whose owner process on this host is gone, at any age. Teardown removes the run's own; since Vitest skips globalSetup teardown on SIGINT and SIGTERM (it calls process.exit()), the container is also removed from the process's `exit` event from the moment it starts.
  - A given server is never restarted. The settings are read back with pg-kit's currentSetting (serverSettings on a given server, every setting passed on a container) and a difference fails setup. With a budget, workers × poolMax + 5 must fit in max_connections minus the reserved slots.
  - Login roles get a password derived from the admin URL, the prefix and the role (HMAC-SHA-256), so concurrent runs on one server agree.
  - The template `<prefix>_t_<16 hex of the fingerprint>` is built under an advisory lock and marked in its database comment (`fingerprint`, `state=building|ready`, `used`); a ready template with the same fingerprint is reused across runs. The fingerprint is SHA-256 over every input file (by relative path and contents, links followed, a broken link refused) and the role and grant specs. A run holds a shared advisory lock on its template until teardown, which also refreshes `used`.
  - Clones are `<prefix>_c_<run start>_<random>_w<VITEST_POOL_ID>`, created on a slot's first call and reset on every later one. A reset empties the target schemas' tables and every table the truncate reaches outside them (foreign keys into them, inheritance children), restores the template's seed rows into all of them (read with ONLY; session_replication_role = replica), rewinds the sequences of the targets and of the emptied tables, and refreshes populated materialized views of the schemas involved, in one transaction; `{ prefix }` also drops prefix schemas the template did not have.
  - The sweep drops, unforced, only names of its own prefix that parse in full: clones older than `staleAfterMs` by their name, templates by their `used` mark; never the live template, this run's clones, a database with sessions or a template another run holds. Names are matched with starts_with, never LIKE.
  - The catalog snapshot covers relations, columns, constraints, indexes, triggers, policies and RLS flags, view definitions, partition keys and bounds, inheritance, relation, column and schema privileges (an owner's own left out), functions with a body digest, and enum, domain (with its constraints), range and composite types. Folded plane schemas merge as a set of lines, so the text does not depend on how many planes exist. rlsCoverage checks that row-level security is enabled (not forced), names tables as `schema.table` and judges a partition by its parent. locksHeld counts granted advisory locks only.
  - Every timer the setup waits on keeps the process alive; a setup that cannot reach a server rejects, and Vitest fails the run.
- **Depends on**: pg-kit (root, ./roles, ./migrate), proc (the default DockerRunner runs on boundedExec), base (clock, random, errorCode), result, guards (./snapshot), log (./redact), http-guard (`isLoopbackHost`), file-lock (`systemProbe`, this process and pid liveness for the owner label), contract-kit for ./testing only; vitest, pg, `@types/pg` (^8) and zod as peers.
- **Injected seams**: DockerRunner, owned here (keel.seams `docker-runner`): ./testing holds its contract and ./testing/docker-runner its fake. Also passed in: `migrate(url)` (the app's production runner), the fingerprint inputs, and optional Clock and Random.
- **Conformance kit**: `describeDockerRunnerConformance` holds every DockerRunner to output passed through unchanged, one argument each, the per-call environment and 127 for a missing docker; it runs against the fake and against dockerRunner with the kit's script as `docker`. The harness self-tests with the fake DockerRunner and a local Postgres:
  - a remote URL is refused, and a `?host=` override and a PGHOST fallback are judged as pg connects;
  - a role URL connects as the role for every admin URL form;
  - the template is reused or rebuilt by fingerprint and by its building or ready mark;
  - the sweep drops only prefixed stale clones, skipping one with a session and a template another run holds;
  - slot reuse resets plane schemas by prefix and reseeds, a materialized view refreshed;
  - a reset restores a table reached through a foreign key from outside the targets, and an inheritance tree row for row;
  - a missing server fails setup, and a container that exits fails it at once with its log;
  - a server setting or a budget the server cannot meet fails setup;
  - rlsCoverage flags new tables and stale exemptions, judging a partitioned table by its parent;
  - the folded snapshot is stable, and a change of each object kind it covers changes it;
  - locksHeld counts per database, by key and in all;
  - barrier releases all parties together (each party that holds a connection while it waits needs its own: a TestDatabase pool holds poolMax, 4 by default, so a barrier of more parties hangs unless the test sizes the pool with `pool({ max: n })`);
  - pg-kit's real-engine cases (its section lists them), in `pg-kit-*.db.test.ts`.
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
export function enqueueInTx(tx: Queryable, boss: PgBoss, queue: string, data: JsonObject,
  o?: { send?: Omit<SendOptions, "db">; slot?: DueSlot; stamp?: { setting: string; field: string } }): Promise<Result<{ id?: string; deduplicated: boolean }, EnqueueFailure>>;  // id set iff not deduplicated
export function installJobs(o: { ownerUrl: string; schema: string }): Promise<void>;         // migrations only, then exit
export function grantJobs(owner: Queryable, o: { schema: string; role: string }): Promise<void>;
export function createJobs(o: { url: string; schema: string; max: number; supervise: boolean; logger?: Logger }): PgBoss;   // no migrate, no cron
export function scopedWorker<T extends Record<string, Json>>(boss: PgBoss, pool: pg.Pool, queue: string,
  o: { settingsFor(data: T): ScopeSettings | undefined; options?: Omit<WorkOptions, "includeMetadata" | "transactional" | "perJobResults" | "batchSize">; logger?: Logger },
  handler: (job: Job<T>, tx: pg.PoolClient) => Promise<void>): Promise<string>;   // a job without a valid scope fails
```
- **Depends on**: pg-kit, jobs, base, result, log; pg-boss (exact) and pg as peers; pg-test as a dev dependency.
- **Adoption**: In nestfinder, provision a dedicated schema and switch producers to the transaction adapter together with the runtime role grants. Drain the old workers before switching queues. Keep the durable slot claim in the caller’s transaction. A DueSlot supplies only a singleton key. Handlers commit separately from job completion and need idempotent effects.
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
export const FileLogFailures: Failures<{ locked: { holder?: LockHolderInfo }; unusable: { path: string; code: string } }>;
export type FileLogFailure = FailureOf<typeof FileLogFailures>;
/** Open recovers: a torn tail is truncated; head.json behind the log is re-derived; a missing dir => new epoch. */
export function fileLogStore<B extends TypedBody>(o: FileLogOptions<B>): Promise<Result<LogStore<B> & { close(): Promise<void> }, FileLogFailure>>;
```
  The memory and file stores use event-log’s `indexedLogStore` and `indexEntry`. Each newline delimits a complete batch with its head and producer watermark. Open replays complete lines, truncates a partial tail and rewrites a compact snapshot with a fresh head cache. Prune, reset and drop replace the snapshot atomically. Close and reopen after an I/O failure. Writes land through event-log's `planWrites`, and the store keeps a `PrunedKey` for each keyed entry that prune removes, through compactions, until the key lands again.
- **Depends on**: event-log, file-store, file-lock, base, result, log; contract-kit as a dev dependency.
- **Adoption**: In timetracking, import retained entries in order into a fresh directory, compare windows and cursors after reopening, then switch the single writer. Keep the old file read-only through rollback and reset clients to the new epoch.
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

- **What it is**: A Node adapter for single-process SQLite services. It stores the same columns as the Postgres adapter, with JSON text for bodies, a generated type column and epoch milliseconds for times. It runs on Node 22.18.0 and later.
- **Public surface**:
```ts
export function sqliteLogMigration(o: { prefix: string; id: number }): SqliteMigration;
export interface SqliteLogStoreOptions<B> extends StoreConfig<B> {
  db: DatabaseSync;
  prefix: string;
  gate?: WriteGate;
  logger?: Logger;
}
export function sqliteLogStore<B extends TypedBody>(o: SqliteLogStoreOptions<B>): LogStore<B>;
```
  - The application adds the migration to its ordered sqlite-kit list. It creates `<prefix>_heads`, `<prefix>_entries` and `<prefix>_producers`, with entries indexed by scope and position and unique by scope and non-null key. Both exports validate the prefix as a lower-case SQLite identifier outside the reserved `sqlite_` namespace. The empty scope, which event-log refuses, stores a random initial epoch for unwritten scopes. This lets a read on a frozen database see the same epoch as the first write or a later reopen. Reset draws a new epoch from `newEpoch` or event-log's `randomEpoch` and clears producer watermarks. Drop permanently retires the scope.
  - Run all writes through the adapter in one JavaScript runtime. Connections to the same file share a writer lane per prefix and scope. A `writeWith` plan runs in that lane after checking for a dropped scope or a duplicate batch. It can await work without holding a SQLite transaction. Commits wait for in-progress pages, so the head and all chunks fetched by `takePage` agree. Readers can continue while a plan waits.
  - The gate is checked on submission and again before committing. A frozen mutation rejects with sqlite-kit's frozen failure as the error cause. Synchronous writes use sqlite-kit's `BEGIN IMMEDIATE` transaction to check the producer and store the entries from `planWrites`, head and producer batch together. Pruning keeps each pruned key's revision, position and removal flag in its row with a null body. Reads, windows and head size exclude these rows.
- **Depends on**: event-log, sqlite-kit, base, result, log and the zod peer. Tests use contract-kit.
- **Injected seams**: db (opened by sqlite-kit), WriteGate, StoreConfig, and `logger?: Logger`.
- **Conformance kit**: event-log's reader, store and hub contracts run with vitestApi against SQLite files. Specific checks cover a freeze during planning, rollback on a refused producer insert, durable epochs, sequence numbers, producer batches and pruned keys across reopens, and plans and snapshots across two connections.
- **Lineage**:
  - mobile-code `docs/research/41-scaling-direction.md` section 4: keeps the single-writer embedded SQLite ruling, which was never built. A shared LogStore makes moving from SQLite to Postgres a store swap.
- **Not included**: cross-process wakeups, because a single process is the premise.

## Vocabulary shared with other domains

Defined here and imported elsewhere:
- **event-log root**:
  - `TypedBody`, `Cursor`, `Entry`, `Write`, `Change`, `Head`, `WriteOutcome` (a status union listed in result's README), `WriteOptions.producer`, `Frame`;
  - the LogReader, LogWriter, LogStore, StoreConfig and Wakeups seams, `PageLimits`, and `EventLog` with `Subscriber`, `Subscription` and `SubscriberCloseReason`;
  - `createSink` and `Sink` with `apply`, `beforeWrite`, `prepare` and `announce`;
  - `EventTypeRegistry`, `RegisteredTypes`, `StoredBodyFailures` and `StoredBodyFailure`;
  - defineEventTypes (registries expose parseStoredBody(body, v)), composeVersionOf, RESERVED_PREFIXES, SinkOp;
  - `logEventTypes`, `TOMBSTONE_TYPE`, `TombstoneBody` and `isTombstone`, which every reader of stored bodies uses to recognise a tombstone;
  - `planWrites`, `PlanInput`, `PlannedWrites` and `PrunedKey`, the writer rules for stores that land batches in memory or in files, and `isEpoch` and `randomEpoch`;
  - `checkWriteBody`, `checkWrites`, `checkPageLimits`, `takePage`, `checkProducer`, `isDuplicateBatch`, `checkName`, `checkScope`, `nameProblem`, `checkBodyText`, `isStorableText`, `unstorableTextAt`, `checkWhole`, `checkFinite` and `MAX_NAME_BYTES`, the body, batch, page, producer, name and bound rules every store shares, used by event-log-postgres and log-stream's ingest handler; agent-contract's schemas take `nameProblem` and `unstorableTextAt`.
- **event-log/reader**: `step`, `createReader`, `readerCursor`, `ReaderState` and `ReaderInput`, run by log-stream's follow().
- **Consumers of the event-log root**:
  - agent-sessions' `./log-route` imports only the `SinkOp` and `Write` types. `agentLogRoute({deltas: 'extend' | 'publish'})` returns `(b: AgentEventBody) => readonly SinkOp<AgentEventBody>[]`. It maps item_delta to an extend on key `<itemId>/<channel>` with field `text`, maps item_final to an append plus a remove of that key, and appends everything else. With `publish`, deltas become `{op: 'publish'}` ops.
  - agent-sessions writes through `sinkFor(key)`, which the app builds as `createSink(log, key, { route: agentLogRoute(...) })`, and registers `sinkFor(key).beforeWrite(() => coalescer.drain())`.
  - agent-sessions, approval-gate, ask and agent-view say `key`, and event-log says `scope`. The mapping is 1:1 through createSink.
  - agent-contract registers the agent types with prefix `''` first. ask owns `ask.`, approval-gate owns `proposal.` and agent-view owns `ui.`. galley registers its own prefix, which holds list_changed.
- **event-log/feed**:
  - `LogRow<B>`, `LogFeed<B>`, `LogFeedHandlers<B>`, `FEED_PHASES`, `FeedPhase` and `changesToRows` are defined here.
  - agent-contract defines `LoggedEvent = LogRow<AgentEventBody>`, and applyEvents reads bodies through `agentEventTypes.parseStoredBody(body, v)`.
  - chat-state imports the `LogFeed` type and receives the instance by injection.
  - event-log/testing/log-feed memoryLogFeed is the only LogFeed fake; chat-state's tests use it.
- **event-log/testing**: `logFeedContract` and `describeLogFeedConformance`, run by log-stream against `createLogFeed`; the reader, store and hub contracts with their factories, run by every store adapter; `memoryLogStore` and `memoryWakeups` in ./testing/log-store.
- **log-stream**: `WIRE_VERSION`, `MIN_WIRE_VERSION`, `RESET_REASONS`, `ResetReason`, `CLOSE_REASONS`, `CloseReason`, `From`, `ResetMessage`, `ServerMessage`, `ClientMessage`, `StreamFailures`, `StreamFailure`, `Authorize`, `LogTransport`, `Connection`, `ConnectionEnd`, `FOLLOW_PHASES`, `FollowPhase`, `follow`, `createLogFeed`, `IngestItem`, `IngestBatch`, `createPusher`, `DropReason`, `AuthorizeProducer` and `IngestOptions`; `TransportFactory` and `TransportUnderTest` in ./testing. An agent running in another process writes through `createPusher` with producerId set to its turn or session id.
- **pg-kit**:
  - `Queryable` is used by auth/pg, galley's stores and jobs-postgres.
  - Also defined here: `ScopeSettings`, `lockKeyFor`, `ROLE_PROBLEMS`, `RoleProblem`, `RoleFailures` and `RoleFailure`, and `Listener`. ./migrate has `Migration`, `defineMigration`, `Applier` and `MigrateResult`, which is a status union listed in result's README, and `PendingFailures`.
  - ./roles has `RoleSpec`, `GrantSpec`, `RolesManifest`, `rolesManifest` and `rolesManifestSchema`. The `k3s-publish` workflow consumes the manifest JSON.
  - The identifier checks `checkIdentifier`, `checkUnreserved`, `quoteIdentifier` and `qualifiedName`, and `errorText`, used by event-log-postgres and pg-test; ./migrate's `invalidIndexes`, which pg-test's ./drift re-exports.
- **pg-test**: `POSTGRES_TEST_IMAGE` (ci-workflows' `postgres-image`, `pinnedImages`), `PG_TEST_URL_ENV`, `createGlobalSetup`, `testDatabase`, `barrier` and `locksHeld`, used by event-log-postgres, jobs-postgres and apps' database suites; ./drift for their catalog gates; ./testing for DockerRunner.
- **file-store**: `writeFileAtomic`, `quarantine`, `FileFailures` and `FileFailure`, used by galley's Markdown notes; cli-pin uses `quarantine`, and push's key file `writeFileAtomicSync` and `createFileAtomicSync`. Also `jsonDocument`, `DocFailures`, `DocFailure` and `LineEvent`.
- **sqlite-kit**: `openDatabase`, `migrate`, `SqliteMigration`, `SqliteFailures` and `SqliteFailure`, used by auth and auth-passkey's ./stores/sqlite. Also `WriteGate`, `TransactionMode` and `catalogSnapshot`.
- **cron**: `CronSpec`, `CronFailures`, `CronFailure`, `parseCron`, `isTimeZone`, `nextAfter`, `latestSlot`, `slotsBetween` and `slotKey`.
- **jobs**: `Schedule`, `DueSlot`, `dueSlots`, `startTicker`, `LEASE_OUTCOMES`, `LeaseOutcome`, `Leased`, `LeaseStore`, `JobContext`, `CleanupContext`, `runLeases`, `RunLeasesOptions`, `HandleResult` and `LeaseRunner`; `leaseStoreContract` and `LeaseStoreSubject` for an app's own stores, which take the time inside the store, let every call settle and, when database-backed, take an injectable now that the subject's `pass` moves.

Imported from other domains:
- **base**: `Json`, `Cancel`, `Clock`, `every`, `Random`, `IdSource`, `BackoffPolicy`, `backoffDelay`, `checkBackoffPolicy` and `retry`, `KeyedLane`, `withTimeout`, `FetchLike`, `WebSocketLike`, `errorCode` (how file-store reads a platform error's code), `jsonEqual` (event-log's no-op rule), `stableStringify` (file-store's canonical JSON), and the fakes in ./testing/clock, ./testing/random, ./testing/fetch and ./testing/web-socket.
- **result**: `Result`, `defineFailures`, `FailureOf`, `InvariantError`, ./invariant `invariant` (jobs' only use of result), and ./http `toErrorBody`.
- **log**: `Logger`. **contract-kit**: `defineContract`, `runContract`, `vitestApi` and `nodeTestApi`; the event-log store adapters take `vitestApi` as a dev dependency to run event-log's contracts.
- **file-lock**: `tryAcquire`, `LockOptions` and `LockFailure`, used by file-store's cas lock; `LockOptions`, `Liveness` and `LockHolderInfo`, used by event-log-file. file-store also takes `LockHolderInfo` and `LockHolderInfoSchema` for its conflict. **guards**: ./snapshot `compareSnapshot` and `SnapshotFailure`. **lifecycle**: `every(PeriodicTask)`, through which apps register pruneAll. **ci-workflows**: node-gate's `squawk` input.
- **http-guard**: `defineErrorCatalog`, `HTTP_STATUS` and `readJson`, used by log-stream's HTTP answers; `isLoopbackHost`, used by pg-test's host check. **proc**: `boundedExec` and `Exec`, under pg-test's default DockerRunner. **log**: ./redact `redactUrl`, which keeps credentials out of pg-test's setup errors.

## Measurements before choices are final

- **NOTIFY and hot-row load**: run on galley's CloudNativePG instance with 1, 10 and 50 scopes writing coalesced extend batches at 5 to 10 per second per scope, plus durable finals. Record commit p50 and p99, wake-to-frame latency and head-row lock waits. If commit p99 or lock waits degrade other writes, galley's route switches from `extend` to `publish` with no code change. If the cost of maintaining `Head.size` dominates, size becomes a computed estimate. A first single-scope baseline, during event-log-postgres's build, on a development machine against the pinned Postgres 17 image in Docker (Node 26.9, one writer on an RLS-scoped pool, system clock, load average 11 to 13, two runs): append commit p50 1.7 to 2.5 ms and p99 2.8 to 3.5 ms (n = 200 per run); extend through SQL concatenation p50 2.8 to 3.0 ms and p99 about 4.1 ms; a write from a second store to a subscriber frame through NOTIFY p50 3.4 to 3.8 ms, at most 5.9 ms (n = 10). The 1, 10 and 50-scope runs, the lock waits and the cluster stay open. The rows a page query fetches at a time (100) are an estimate, not measured.
- **Reconnect mid-stream on a phone**: background iOS Safari during a long reply, then resume. The text so far must appear exactly once through createLogFeed, and the time to show it is recorded. Not yet measured; followContract covers the rule on the fake clock.
- **LISTEN robustness**: kill the listener backend, fail over the primary, and restart the pod during writes. Nothing may be missed, re-reads must happen within the backoff cap, and one connection must serve both the log and job channels on the -rw service. Partly done on a development machine against Postgres 17 in Docker: with two channels on one listener connection, killing its backend with pg_terminate_backend fired `onReconnect` once, a new backend listened, and notifications on both channels arrived again. No timings were recorded in that run. During event-log-postgres's build, on a development machine against the pinned Postgres 17 image (load average about 11, listener backoff 10 to 50 ms, two runs of ten kills): terminating the listener's backend fired onReconnect after 7.9 to 9.2 ms at p50 and at most 12.4 ms, and three writes made during the outage all reached a hub subscriber within 9.3 to 11.0 ms at p50 and at most 14.6 ms, with none of the 40 seqs missed in either run. Failover, a pod restart, one connection serving the log and job channels on the -rw service, and the same runs on the cluster stay unmeasured and need the cluster.
- **SSE through Traefik from a phone on cellular**: measure first-byte flush, keep-alive against the proxy idle timeout, and HTTP/2 reuse. This sets keepAliveMs and writeTimeoutMs. Not yet measured: both are the app's options, with no default in log-stream.
- **Transcript size**: count the first app's collapsed entries per scope per week. This sets maxReplay and the window() page size. Not yet measured.
- **Ingest**: kill the pusher between POST and response, and confirm the batch lands once. Measure the overflow behaviour at maxBufferBytes. Done in process during log-stream's build, on a development machine against a real loopback HTTP server (node:http on 127.0.0.1, the platform fetch, a memory store, Node 26.14.0, three runs): with the socket destroyed after the batch landed and before the answer, the pusher retried the same batch number once and it landed once (head seq 10 for 10 writes, 2 POSTs, 56 to 116 ms with a 50 ms full-jitter base). With one POST held in flight, 213-byte items and the cap at half the pushed bytes, every ephemeral past the cap was dropped oldest first (500 of 500 and 5,000 of 5,000) and every write landed (1,501 of 1,501 and 15,001 of 15,001); a push cost 1.4 to 1.9 µs at 1,000 buffered items and 4.7 to 5.1 µs at 10,000. A pusher process killed between POST and response, and the same runs through the proxy or from a phone, stay unmeasured.
- **pg-boss at the pinned version**: the per-call database option joined raw pg, fromDrizzle and fromKysely transactions in commit and rollback tests. The worker read the scoped rows under RLS as the runtime role.
- **Migration runner and planes**: two runners on a barrier, ten concurrent openPlane calls, lock_timeout under a held lock, INVALID index reporting, and template clone time. Partly done on a development machine against Postgres 17 in Docker, during pg-kit's build:
  - A runner waiting in a blocking `pg_advisory_lock` deadlocked with `CREATE INDEX CONCURRENTLY` in the holder's migration: the waiter failed with 40P01 and the index build with 55P03 under a 1 s lock_timeout. With polled locking, two runners on a barrier gave one `applied` and one `current`. This settled the polling rule.
  - Ten concurrent openPlane calls for one schema gave one apply.
  - A raw `CREATE SCHEMA IF NOT EXISTS` race failed with 23505 in 140 of 160 calls (20 rounds of 8 concurrent clients), so ensureSchema counts it as success.
  - Shortened schema names of 63 bytes, and a kept one of 54, were created exactly as given.
  - Serializable retry, on a development machine against the pinned PostgreSQL 17.12 image with fsync on (not tmpfs), two callers on a barrier and the winner's WAL flush held by commit_delay, 50 runs each: immediate retries with `retries: 3` spent the whole budget in 50 of 50 at a 30 ms hold (20 of 20 at 10 ms), ending in the 40001 that CI on Linux with real fsync showed; with the paused retry (SERIALIZABLE_BACKOFF) `retries: 3` succeeded in 50 of 50 at 30 ms and failed 2 of 20 at 60 ms, and `retries: 4` succeeded in 50 of 50 at 60 and 100 ms. With fsync off the hold does not happen and every configuration succeeded within three runs, which is why the earlier measurement with fsync off saw no exhaustion. The default's guaranteed pauses add up to 10, 30, 70, 150 and 310 ms after 1 to 5 retries; pg-kit's README advises 3 where commits finish within about 50 ms and 4 or more where they can take 100 ms.
  - INVALID index reporting, run in pg-test's suite against the pinned PostgreSQL 17.12 image: a failed `CREATE UNIQUE INDEX CONCURRENTLY` in a migration gives `failed` with 23505 and the index as `schema.index` in `invalidIndexes`, equal to a direct `invalidIndexes` call. Under a pinned search_path the name stays qualified, a mixed-case schema comes back quoted, and `DROP INDEX` of the reported text removes it.
  - Template clone time, during pg-test's build, on a 10-core development machine (Docker, the pinned image on tmpfs with fsync and full_page_writes off, Node 26.9, load average 6 to 18, n = 10 each): 7.9 to 11.8 ms for a small template (3 tables), 11.5 to 15.1 ms for 50 tables of 100 rows each with an index. A reset with reseed took 9.4 to 12.1 ms and 68.7 to 79.9 ms for the same two, so for large schemas a fresh clone is cheaper than a reset; pg-test keeps per-slot clones with resets. Container start to first query: 0.9 to 1.2 s. A container whose server refuses a setting failed setup in 1.8 to 1.9 s with its log. The harness's waits and budgets (clone wait 10 s, connect timeout 5 s, about 50 s for a container to answer, 300 s per docker call, 4 connections per pool by default) are estimates.
  - Still open: the same runs on the cluster, on Linux and on the Node floor.
- **event-log-file on local-path volumes**: append plus fsync latency, compaction time at 10k and 100k entries, and recovery after kill -9 during an append and during a compaction.
- **Node floor for node:sqlite**: the CI floor leg runs sqlite-kit's and event-log-sqlite's suites without flags and records the lowest passing Node version; each package keeps the default floor if >=22.18.0 passes. Measured for sqlite-kit: its suite passes on Node 22.18.0 without flags on a development machine (node:sqlite prints its experimental warning there), so sqlite-kit keeps the default floor. The event-log-sqlite suite also passes without flags on Node 22.18.0 and 24.11.0 on a development machine, with the experimental warning on both. It keeps the default floor.
- **Cron DST**: compare 8 years of transitions in two zones against an independent implementation. Done: cron's `test/reference.test.ts` checks every transition from 2026 to 2033 in Europe/Berlin, America/New_York and Pacific/Auckland, and the day-long jumps of Pacific/Kiritimati, Pacific/Apia and America/Sitka, against a minute-by-minute reading, and agrees.
- **Hub fan-out**: 200 subscribers on one scope with one stalled. The others must keep p99 under 100 ms, and the stalled one must be dropped at maxQueued. Done in process: createEventLog over memoryLogStore on base's system clock, maxQueued 64, Node 26.9 on a development machine, 1,000 awaited appends. Latency runs from the start of each write to the frame handler. Over six runs the 199 healthy subscribers received all 199,000 frames each time, with p50 0.025 to 0.026 ms, p99 0.13 to 0.15 ms and max 1.0 to 1.1 ms. A paced variant of the same run, 300 writes 2 ms apart on a previous revision of event-log, gave p99 0.09 to 0.67 ms and max 6.6 ms. The stalled subscriber, whose handler never settles, was closed `dropped` during the 65th write (one frame in its handler and 63 queued), and no healthy subscriber was closed. Unmeasured: fan-out behind a real store and its notifications, through log-stream's transports, and on the pinned Node 26.14.0.

## Open decisions

None for this domain. The workspace includes cron, event-log, pg-kit, file-store, sqlite-kit, jobs, log-stream, event-log-postgres, pg-test, jobs-postgres, event-log-file and event-log-sqlite. Their publication waits on keel's release workflow, and the switches of the source projects named in the lineage wait on that publication. Wave 8 adds jobs-postgres and event-log-file. Wave 9 adds event-log-sqlite.
