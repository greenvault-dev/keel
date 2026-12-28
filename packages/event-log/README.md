# @keel-kit/event-log

## Purpose

The sequenced log every live feature is built on. Each scope (a chat, a document, a list) has dense seqs and
an epoch. A write is an append, an upsert, an extend or a remove; reads return collapsed snapshots, and
deltas exist only in live frames. The package holds the log contract and its storage seams, the in-process
hub that fans writes out to subscribers, the sink every writer goes through, the event-type registries that
version stored bodies, the one pure client reader (`./reader`) and the client row feed (`./feed`). Every
subpath is platform neutral: no Node and no DOM.

## Install

```sh
pnpm add @keel-kit/event-log @keel-kit/base @keel-kit/log @keel-kit/result zod
pnpm add -D @keel-kit/contract-kit   # only for the contracts in @keel-kit/event-log/testing
```

`@keel-kit/contract-kit` is an optional peer: the root, `./reader`, `./feed` and the fakes under
`./testing/log-store` and `./testing/log-feed` never load it, but `@keel-kit/event-log/testing` imports it,
so a project that runs the contracts installs it itself (and `vitest` for `@keel-kit/contract-kit/vitest`).

Pin exact versions in applications. Available once keel's packages are published. Node 22.18 or newer.

| Entry | Platform | What |
|---|---|---|
| `@keel-kit/event-log` | neutral | the contract types, `createEventLog`, `createSink`, registries, cursors, `planWrites`, the shared store rules |
| `@keel-kit/event-log/reader` | neutral | `createReader`, `step`: the client rules |
| `@keel-kit/event-log/feed` | neutral | `LogRow`, `LogFeed`, `FeedReset`, `changesToRows` |
| `@keel-kit/event-log/testing` | neutral | the reader, store, hub and feed contracts, `SEED_SCENARIOS` (needs `@keel-kit/contract-kit`) |
| `@keel-kit/event-log/testing/log-store` | neutral | `memoryLogStore`, `memoryWakeups` (tests and development only) |
| `@keel-kit/event-log/testing/log-feed` | neutral | `memoryLogFeed`, the only LogFeed fake |

## API

The signatures as the type declarations give them; every generic body defaults to `TypedBody`.

```ts
// The contract
type TypedBody = { type: string }   // an alias, so that it also counts as JSON
interface Cursor { epoch: string; seq: number }   // text "<epoch>.<seq>"; epoch [a-z2-7]{1,26}; seq a whole number from 0
function formatCursor(c: Cursor): string;          // throws InvariantError for a cursor parseCursor would refuse
function parseCursor(s: string): Cursor | undefined;   // split at the last "."; undefined for anything else
function isEpoch(s: string): boolean;
function randomEpoch(random: Random): () => string;    // 26 base32 characters, 128 bits
interface Entry<B> { seq: number; pos: number; at: number; v: number; body: B; key?: string; rev?: number; field?: string }
type Write<B> = { op: "append"; body: B } | { op: "upsert"; key: string; body: B }
  | { op: "extend"; key: string; field: string; body: B } | { op: "remove"; key: string };
type Change<B> = { kind: "entry"; entry: Entry<B> }
  | { kind: "delta"; key: string; seq: number; at: number; v: number; rev: number; field: string; body: B };
interface Head { epoch: string; seq: number; floor: number; size: number; gone: boolean }
type WriteOutcome<B> = { status: "landed"; from: number; seqs: (number | null)[]; head: Head; changes: Change<B>[] }
  | { status: "duplicate"; head: Head } | { status: "scope_gone" };
interface WriteOptions { producer?: { id: string; batch: number } }
interface PageLimits { limit: number; maxBytes: number }   // maxBytes: UTF-8 bytes of the bodies' JSON
interface Page<B> { entries: Entry<B>[]; head: Head; more: boolean }
interface LogReader<B> {
  read(scope: string, after: number, o: PageLimits): Promise<Page<B>>;
  window(scope: string, o: { beforePos?: number; limit: number; maxBytes: number }): Promise<Page<B>>;
  head(scope: string): Promise<Head>;
}
interface LogWriter<B> {
  write(scope: string, w: readonly Write<B>[], o?: WriteOptions): Promise<WriteOutcome<B>>;
  writeWith(scope: string, plan: (get: (key: string) => Promise<Entry<B> | undefined>) => Promise<readonly Write<B>[]>,
    o?: WriteOptions): Promise<WriteOutcome<B>>;
  prune(scope: string, before: { at?: number; seq?: number }): Promise<{ removed: number; floor: number }>;
  resetScope(scope: string): Promise<Head>;
  dropScope(scope: string): Promise<void>;
}
interface LogStore<B> extends LogReader<B>, LogWriter<B> {}
interface StoreConfig<B> { clock: Pick<Clock, "now">; versionOf(body: B): number; newEpoch?(): string }
interface Wakeups { start(onWake: (scope: string, seq: number) => void, onReconnect: () => void): Promise<void>; stop(): Promise<void> }
interface Frame<B> { epoch: string; from: number; head: number; changes: Change<B>[] }   // covers (from, head]
interface PrunedKey { rev: number; pos: number; removed: boolean }   // what a store keeps of a pruned keyed entry
function planWrites<B extends TypedBody>(o: { writes: readonly Write<B>[]; held(key: string): Entry<B> | undefined;
  pruned(key: string): PrunedKey | undefined; seq: number; at: number; versionOf(body: B): number })
  : { seqs: (number | null)[]; entries: Entry<B>[]; changes: Change<B>[]; seq: number };
function checkWriteBody<B extends TypedBody>(body: B, versionOf: (b: B) => number, what?: string): void;
                                             // throws for an untyped, log. or unregistered body, as planWrites does
// The rules every store shares
function checkPageLimits(o: PageLimits): void;   // InvariantError unless limit >= 1 is whole and maxBytes >= 0
function takePage<B>(next: (after: Entry<B> | undefined, count: number) => Promise<readonly Entry<B>[]>,
  o: PageLimits, chunk: number): Promise<{ taken: Entry<B>[]; more: boolean }>;
function checkProducer(o: WriteOptions | undefined): { id: string; batch: number } | undefined;   // id a name, batch whole
function isDuplicateBatch(last: number | undefined, batch: number): boolean;   // batch <= last landed
const MAX_NAME_BYTES = 1024;
function checkName(value: string, what: string): string;   // non-empty, <= MAX_NAME_BYTES in UTF-8, no U+0000 or lone surrogate
function checkScope(scope: string): string;                 // checkName for a scope
function checkBodyText(body: unknown, what?: string): void; // no U+0000 or lone surrogate in any string or property name
function isStorableText(s: string): boolean;                 // no U+0000 and no lone surrogate
function nameProblem(value: unknown): string | undefined;    // checkName's rule without the throw, for a wire's own refusal
function unstorableTextAt(body: unknown): (string | number)[] | undefined; // path of the first unstorable string or name
function checkWhole(n: number, what: string): number;       // a safe integer: read's after, window's beforePos, prune's before.seq
function checkFinite(n: number, what: string): number;      // a finite number: prune's before.at
function checkWrites<B extends TypedBody>(w: readonly Write<B>[], versionOf: (b: B) => number): void;
                                             // the whole batch as planWrites checks it, before anything lands

// The hub
const SUBSCRIBER_CLOSE_REASONS: readonly ["dropped", "failed", "gone", "reset"];
interface Subscriber<B> { frame(f: Frame<B>): void | Promise<void>; ephemeral?(b: B): void; closed?(r: SubscriberCloseReason): void }
type Subscription = Cancel & { ready: Promise<Head> };
interface EventLog<B> extends LogReader<B>, LogWriter<B> {
  announce(scope: string, o: WriteOutcome<B>): void;
  publish(scope: string, body: B): void;
  subscribe(scope: string, h: Subscriber<B>): Subscription;
  onSubscribers(fn: (scope: string, count: number) => void): Cancel;
  start(): Promise<void>; stop(): Promise<void>;
}
function createEventLog<B>(o: { reader: LogReader<B>; writer?: LogWriter<B>; wakeups?: Wakeups; clock: Clock;
  maxQueued: number; readPage: PageLimits; logger?: Logger }): EventLog<B>;

// The sink
type SinkOp<B> = Write<B> | { op: "publish"; body: B };
interface Sink<B extends TypedBody> {
  readonly scope: string;
  write(bodies: readonly B[], o?: WriteOptions): Promise<WriteOutcome<B>>;   // apply of the routed ops
  apply(ops: readonly SinkOp<B>[], o?: WriteOptions): Promise<WriteOutcome<B>>;
  prepare(): Promise<void>; announce(o: WriteOutcome<B>): void; beforeWrite(hook: () => Promise<void>): Cancel;
}
function createSink<B extends TypedBody>(log: EventLog<TypedBody>, scope: string, o?: { route?(b: B): readonly SinkOp<B>[] }): Sink<B>;

// Registries
const RESERVED_PREFIXES: readonly ["log.", "ask.", "proposal.", "ui."];
const StoredBodyFailures: Failures<{ unknown_type: { type: string }; unknown_version: { v: number }; invalid: {} }>;
interface EventTypeRegistry<T extends Record<string, z.ZodType>> {
  readonly prefix: string; readonly version: number; readonly types: T;
  parseStoredBody(body: unknown, v: number): Result<Body<T>, StoredBodyFailure>;
}
function defineEventTypes<T extends Record<string, z.ZodType>>(o: { prefix: string; version: number; types: T;
  upgrade?: Record<number, (body: Json) => Json> }): EventTypeRegistry<T>;
function composeVersionOf(...r: RegisteredTypes[]): (body: TypedBody) => number;
const logEventTypes: EventTypeRegistry<{ "log.removed": ... }>;
const TOMBSTONE_TYPE = "log.removed"; interface TombstoneBody { type: "log.removed"; key: string }
function isTombstone(body: unknown): body is TombstoneBody;
```

### Writing

- Each write that lands takes the next seq of its scope; a no-op takes none. An upsert of an equal body (and
  version), a remove of an absent key and an extend by the empty string are no-ops.
- A batch is atomic. A key written twice in one batch lands only its last version, at the position of its last
  write; the earlier writes report `null` in `seqs`.
- Keyed entries carry `rev`, the number of landed writes to the key, and `pos`, the seq of its first landing,
  which never moves, also through a remove and a later upsert. A remove stores the tombstone
  `{ type: "log.removed", key }`, which reads return and `window()` leaves out.
- `extend` appends the text in `body[field]` to the held value's field. On a key whose stored entry was itself
  extended on that field, the live change is a `delta` carrying only the appended text; otherwise (first
  landing, after an upsert) it is an entry with `field` set.
- A producer numbers its batches: a batch at or below the last one landed for that producer is `duplicate`
  and takes no seq. `resetScope` forgets the producers, so the next batch of any producer lands, whatever
  its number.
- `prune` removes entries older than a seq or a time and raises `floor` to the highest seq removed. A store
  keeps the `rev` and `pos` of every keyed entry it prunes (a `PrunedKey`, with whether it was a tombstone)
  until the key lands again, so the key's next write continues its rev at its first pos, and a reader that
  still holds the key accepts it. An upsert of a pruned key always lands, and a remove of a pruned live key
  lands a tombstone; a remove of a pruned tombstone is a no-op.
  `resetScope` empties the scope into a new epoch at seq 0. `dropScope` is final: writes return `scope_gone`.
- `writeWith(scope, plan)` runs `plan` inside the scope's serialized lane, so `get(key)` sees the committed
  value. Writes to one scope run one at a time; scopes never wait on each other. The producer and the scope
  are checked before the plan: for a duplicate batch or a gone scope `writeWith` returns `duplicate` or
  `scope_gone` without calling `plan`. A store that implements `LogWriter` keeps this order; the store
  contract checks it.
- Writing an unregistered type or a `log.` type is a bug and throws `InvariantError`, for every write of the
  batch, also one that a later write supersedes. Writes are checked by type name only: neither the sink nor
  the store parses a body against its schema, so a body its schema refuses lands and later reads back as
  `invalid` from `parseStoredBody`. Parse bodies where they enter the app, for example with
  `registry.types[body.type].parse(body)`, before writing them. `planWrites` is the writer rules as a pure function, for
  stores that keep their entries in memory or files; it takes the stored entry (`held`) and the pruned mark
  (`pruned`) of each key the batch names. `checkWriteBody` is the same body check on its own, for a handler that
  takes writes from outside and refuses a bad one before it writes.
- Every store cuts pages and judges producer batches by the same rules, exported so a store imports them:
  `takePage` takes entries in order until the limit or the byte budget (a body's JSON text in UTF-8) is reached,
  always at least one, asking its source for one entry more than still fits so a full page learns whether
  anything follows; `checkPageLimits` refuses a malformed limit; `checkProducer` and `isDuplicateBatch` are the
  producer rule. `memoryLogStore` uses all four.
- Every store refuses the same names, body strings and bounds, with `InvariantError`, before it touches
  storage: a scope, a key or a producer id must be a non-empty string of at most `MAX_NAME_BYTES` (1024)
  bytes in UTF-8 without U+0000 or a lone surrogate (`checkName`); no string or property name of a body may
  hold U+0000 or a lone surrogate (`checkBodyText`, part of `checkWriteBody` and `checkWrites`); `read`'s
  `after`, `window`'s `beforePos` and `prune`'s `before.seq` are whole numbers (`checkWhole`) and
  `before.at` a finite one (`checkFinite`). The bounds are what a database store can hold, so a log that runs
  on `memoryLogStore` in tests runs on a database too. A refusal is a rejected promise, never a synchronous
  throw, so a caller's `.catch` sees it. The store contract checks each.

### Reading

`read(scope, after)` returns collapsed entries with `seq > after` in seq order; `window()` returns the newest
entries by `pos` below `beforePos`, oldest first, without tombstones. Both stop at `limit` entries or at
`maxBytes` of body JSON, but a page always holds at least one entry. Each page is one snapshot with its head.

Reads, live frames and what `step()` delivers also carry tombstones, `{ type: "log.removed", key }`, for
removed keys. The body type `B` does not name them, so a switch over `B`'s types compiles and then falls
through for a tombstone. Handle bodies through a parameter typed `B | TombstoneBody` and test with
`isTombstone` first; it narrows to `TombstoneBody`, and the rest of the switch stays exhaustive over `B`:

```ts
function applyBody(body: NoteBody | TombstoneBody): void {
  if (isTombstone(body)) return forget(body.key);
  switch (body.type) {
    case "notes.added": /* ... */ break;
  }
}
for (const change of delivered) if (change.kind === "entry") applyBody(change.entry.body);
```

On a value typed plainly as `B`, TypeScript narrows a tombstone to `never`; read the key from the entry's
`key` there instead.

### Registries

Each owner of a type prefix declares its types once. `v` on every entry is the version of the registry that
owns the body's type; stores get it from `versionOf`, which is `composeVersionOf(...)` of every registry the
app uses, event-log's own `log.` registry included. Read stored bodies back only through
`registry.parseStoredBody(body, v)`: it upgrades an older body step by step through `upgrade` (a missing step
keeps the body) and returns `unknown_type`, `unknown_version` or `invalid`. A step may rename a type: an
older body is judged by the type it has after the upgrade, and only a type outside the registry's prefix, or
an unknown name at the current version, is refused before it.

```ts
const notes = defineEventTypes({
  prefix: "notes.",
  version: 2,
  types: { "notes.added": z.object({ type: z.literal("notes.added"), title: z.string() }) },
  upgrade: {
    1: (b) => (typeof b === "object" && b !== null && !Array.isArray(b) ? { ...b, title: b["name"] ?? "" } : b),
  },
});
const store = memoryLogStore({ clock, versionOf: composeVersionOf(notes) });
```

### The hub and the sink

```ts
const log = createEventLog({ reader: store, writer: store, wakeups, clock, maxQueued: 256,
  readPage: { limit: 500, maxBytes: 1_000_000 }, logger });
await log.start();
const sink = createSink<NoteBody>(log, scope);
await sink.write([{ type: "notes.added", title: "first" }]);

const sub = log.subscribe(scope, { frame: (f) => send(f), closed: (r) => end(r) });
const head = await sub.ready;   // read (cursor, head.seq], then every frame arrives after it
```

- `ready` resolves with a head; a read up to it plus every frame that follows loses nothing. No subscriber
  ever sees a frame start past its previous head: when the hub is behind (a write landed elsewhere and its
  wake has not arrived), it first re-reads from its own cursor.
- That re-read is collapsed like any read, so a keyed revision superseded before it is never framed. Live
  subscribers of one scope agree on the latest value of every key and on order, not on the set of seqs: a
  subscriber on a hub that was behind, in this process or another, skips seqs that a hub that kept up
  framed. Compare state per key, never the list of seqs delivered; a consumer that must see every revision
  of a key appends instead of upserting.
- A wake is a hint: it re-reads from the hub's cursor, and a wake at or below it does nothing. A reconnect
  re-reads every subscribed scope. A wake that arrives while a write of this hub is in flight waits until
  that write's announce, so a local extend still reaches subscribers as a delta.
- A subscriber holds at most `maxQueued` frames and ephemerals not yet handled (the one in its handler
  included); the next one closes it with `closed("dropped")`. A `frame` or `ephemeral` handler that throws
  or rejects closes it with `closed("failed")`, and the error goes to the logger as
  `event_log.subscriber_failed`.
- `resetScope` closes subscribers with `reset`, `dropScope` with `gone`. `stop()` stops the wakeups and waits
  for queued hub work; subscriptions stay.
- `publish` is ephemeral: no seq, this process only, after everything announced before it.
- Every writer to a scope goes through `createSink`, transactional writers included: they call `prepare()`
  before their transaction and `announce(outcome)` after commit. A sink's `beforeWrite` hook runs before any
  write another sink starts on the same scope, and never before its own sink's writes. A write that starts
  while the hook runs waits for that run and then runs it again, so the flush it sees started after it. The
  hook writes through its own sink: while it runs, that sink's writes belong to the flush, skip hooks
  already running and never re-enter one. A hook that writes through a different sink waits on itself, so
  it never does. A `publish` routed before the call's first write goes out first; the others go out after
  the batch lands, and not for a duplicate batch.
- `apply(ops)` lands ready-made ops (writes, removes included, and publishes) with the same hooks and
  publish order as `write`, which is `apply` of the routed ops. A handler that receives batches from another
  process lands them through `apply`, never past the sink.
- A batch of publishes only, with a producer, lands as an empty write: it takes no seq, but the store
  records the producer's batch, and every publish waits for that write. A retry is then `duplicate` and
  publishes nothing. Without a producer such a batch publishes at once and reads the head. A publish ahead
  of the first write of a batch that also writes still goes out before the write, so a retry of that batch
  repeats it.

### Serving a reader

The hub and `step()` are the two ends of a subscription. `@keel-kit/log-stream` carries a scope between them:
`serveScope`, `sseResponse` and `createWsSubscriptions` on the server, `follow` and `createLogFeed` on the
client, with authorization, resumption, backoff and the connection rules below already in place. Use it rather
than writing a transport.

What follows is the protocol that transport implements, for reading its behaviour or for carrying a scope over
a channel it does not serve. A server that feeds a client's reader does this, in order:

1. `log.subscribe(scope, { frame, closed })` first, and buffer every frame until step 5. `closed` ends the
   connection; the client then subscribes again. When the connection ends, cancel the subscription and stop
   the replay loop, so nothing more is sent on it.
2. `const head = await sub.ready`. The client sent its cursor (`readerCursor(state)`), or null when it holds
   nothing.
3. If the cursor's epoch differs from `head.epoch`, its seq is past `head.seq`, or its seq is below
   `head.floor`, send `{ t: "reset", cursor: { epoch: head.epoch, seq: head.seq }, replay: "full" }` and
   replay from 0. Otherwise replay from the cursor's seq (0 for null).
4. Replay: `read(scope, after, limits)` page by page until `more` is false, each page sent as
   `{ t: "replay", epoch: head.epoch, changes }` with every entry as `{ kind: "entry", entry }`. A page whose
   `head.epoch` is not `head.epoch` means the scope was reset meanwhile: end the connection. Entries past
   `head.seq` are harmless; the reader never delivers a seq twice.
5. Send `{ t: "caughtUp", cursor: { epoch: head.epoch, seq: head.seq } }`, then the buffered frames in order
   as `{ t: "live", ...frame }`, then every later frame as it arrives.

`replay: "none"` instead of `"full"` tells the reader to keep nothing and start at the reset cursor, for a
client that reloads its view through `window()`; skip step 4 then.

The client side, around `step()`:

- On every (re)subscribe, feed `{ t: "subscribing" }`, then only the messages of that connection. The reader
  cannot tell connections apart, so drop every message from a connection that was closed or replaced, for
  example with a connection number checked on each message. A stale replay or caughtUp fed after a newer
  subscribe loses changes without an error.
- On `resetConsumer`, drop what the consumer holds before handing it the next delivery. On `resubscribe`,
  close the connection and subscribe again from `readerCursor(state)`.

### ./reader

```ts
const READER_PHASES: readonly ["replaying", "live"];
interface ReaderState { epoch: string | null; seq: number; delivered: number; phase: ReaderPhase; keys: ReadonlyMap<string, ReaderKey> }
type ReaderInput<B> = { t: "subscribing" } | { t: "replay"; epoch; changes } | { t: "caughtUp"; cursor }
  | ({ t: "live" } & Frame<B>) | { t: "reset"; cursor; replay: "full" | "none" };
function createReader(from: Cursor | null): ReaderState;
function step<B>(s: ReaderState, i: ReaderInput<B>): { state; deliver: Change<B>[]; resubscribe?: true; resetConsumer?: true };
function readerCursor(s: ReaderState): Cursor | null;
```

`step()` is the only implementation of the client rules. A replay is a snapshot and is never gap-checked; the
cursor becomes caughtUp's head. While replaying, a live frame that starts past the cursor is discarded, and
a live frame that holds a delta the reader cannot place is applied only up to it, with the cursor kept, so
the replay restates that key; once
live, such a frame means one was lost and the reader asks to resubscribe, once. A frame from another epoch is
dropped. Nothing at or below the highest seq delivered is delivered again. A delta at or below the held rev is
dropped, one past the next rev is a gap (nothing of its frame is delivered). A full extend value that follows
delivered text yields a delta with only the unseen suffix; a value that does not extend it returns
`resetConsumer` and `resubscribe` with a reader started from nothing. A tombstone clears its key. A server
reset clears every key and returns `resetConsumer`.

### ./feed

```ts
interface LogRow<B = Json> { seq: number; at: number; v: number; body: B;
  kind?: "entry" | "delta"; key?: string; rev?: number; field?: string }
const FEED_PHASES: readonly ["replaying", "live", "offline"];
interface FeedReset { replay: "full" | "none" }
interface LogFeed<B> { subscribe(h: { onRows(r: LogRow<B>[]): void; onReset(r: FeedReset): void; onPhase(p: FeedPhase): void }): Cancel }
function changesToRows<B>(c: readonly Change<B>[]): LogRow<B>[];
```

`changesToRows` maps what `step()` delivered: an entry to its seq, time, version and body, with `kind:
"entry"` and its key, rev and field when it has them; a delta to the same fields with `kind: "delta"`, its
key, rev and field, its body carrying only the unseen text of that field. A consumer replaces what a key held
on an entry row and appends on a delta row. An `upsert` followed by `extend`s on the same key gives an entry
for the upsert, an entry for the first extend (the whole value, now extended on its field) and deltas after
that, so a consumer that only concatenates doubles the start; one that reads `kind` holds the stored text.
A row without `kind` is a whole value.

`onReset(r)` says what the rows after it restate: `"full"`, everything from the start; `"none"`, only what
lands from the reset on, so a view that shows older rows loads them with a page read (`window()` behind the
transport).

## Seams

For small synchronous journals, `indexedLogStore` owns the memory index, sequencing, producer watermarks, pagination and pruning. Its optional journal loads a scope, checks availability and persists each mutation synchronously. An append includes the landed entries and optional producer. Other mutations require a snapshot. Replay entries in order through `indexEntry`. If persistence fails, the journal must refuse subsequent access until recovery. The file adapter demonstrates this lifecycle.

The package owns `log-store` and `log-feed` (`keel.seams`). Storage comes in as `LogReader` and `LogWriter`,
cross-process hints as `Wakeups`, versions as `StoreConfig.versionOf`, epochs as `newEpoch` (default
`randomEpoch`; `memoryLogStore` takes `random?: Random`, default `systemRandom`), time as base's `Clock`,
and logging as `logger?: Logger`. The client feed is `LogFeed`.

```ts
// ./testing
logReaderContract, logStoreContract, hubContract, logFeedContract, SEED_SCENARIOS, SEED_NAMES, applyToStore, contractEventTypes
describeLogReaderConformance(make: () => LogReaderFactory, api, o?)   // (cfg) => { reader; apply(scope, step) }
describeLogStoreConformance(make: () => LogStoreFactory, api, o?)     // (cfg) => LogStore; reader cases included
describeHubConformance(make: () => HubFactory, api, o?)               // (cfg) => { store; wakeups; remoteWrite; reconnect; settle }
describeLogFeedConformance(make: () => LogFeedHarness<Json>, api, o?) // { feed; push; reset(mode?: FeedReset); phase }

// ./testing/log-store
memoryLogStore(cfg: StoreConfig<B> & { notify?(scope, seq): void; random?: Random }): LogStore<B>   // new epoch per instance
memoryWakeups(): Wakeups & { wake(scope, seq): void; reconnect(): void; readonly started: boolean }
// ./testing/log-feed
memoryLogFeed<B>(): LogFeed<B> & { push(rows): void; reset(r?: FeedReset): void; phase(p): void; readonly subscribers: number }
```

- A factory receives the contract's configuration (a fake clock it sets per step, and the versions of the
  `test.` types) and builds a fresh store on it. Each case calls `make` once and the factory it returns once,
  and every case writes to the same scope names, so the store the factory returns must be empty. In memory a
  new instance is empty; on a database, empty the log's tables in the factory, before it builds the store,
  and keep the conformance file's cases sequential (the default) on that database:

  ```ts
  import { vitestApi } from "@keel-kit/contract-kit/vitest";
  import { describeLogStoreConformance } from "@keel-kit/event-log/testing";

  describeLogStoreConformance(
    () => async (cfg) => {
      await admin.query("truncate log.entries, log.heads, log.producers"); // the log's own tables
      return myLogStore({ ...cfg, pool });
    },
    vitestApi,
    { label: "myLogStore" },
  );
  ```
- `HubSubject.remoteWrite(scope, writes, { lost })` writes as another process would, past the hub; `lost`
  plays a notification that never arrives. `settle()` resolves once every owed wake has been delivered.
- `memoryLogFeed` checks that pushed seqs rise past every row pushed since the last reset and throws
  `InvariantError` otherwise, as a real feed never delivers a row twice. Like a real feed it holds the rows
  pushed since the last reset, so a late subscriber gets the current phase, then those rows, then what
  follows; `reset()` says `{ replay: "full" }` unless told otherwise.
- `logFeedContract` checks that a late subscriber's rows since its last reset equal an early one's, and that
  `onReset` names its replay.

## Testing

- `test/conformance.contract.test.ts` runs the store, reader, hub and feed contracts against
  `memoryLogStore`, `memoryWakeups` and `memoryLogFeed`. The store contract covers every seed scenario (append,
  supersede, extend, remove, noop, prune, reset, drop, oversized, producer_retry) through reads paged one
  entry at a time and windows paged backwards, plus the names, body strings and bounds every store refuses
  (and names of exactly `MAX_NAME_BYTES` landing), dense seqs, no-op writes, extend deltas, last-in-batch,
  tombstones, producer duplicates, an empty producer batch that takes no seq but is recorded, a reset
  forgetting the producers, writeWith skipping its plan for a
  duplicate or a gone scope, scope_gone, per-scope serialization on a gate with another scope landing
  meanwhile, reserved types and prune floors. The hub contract runs on base's fake clock and waits only on
  explicit signals: a published marker proves everything before it was delivered. It tells a slow
  subscriber (`dropped`) from one whose handler throws (`failed`).
- `test/reader.test.ts`: one test per `step()` rule. `test/registry.test.ts`: overlaps, upgrades and every
  `parseStoredBody` failure kind, a renamed type included. `test/sink.test.ts`: routing order, `apply` of ready-made
  ops with a remove, hooks before `apply`, a retried producer batch of publishes only that publishes once,
  two hooks that write through their own sinks without re-entering, and cancel. The hub contract also holds a second
  writer back while a gated hook is in flight.
  `test/cursor.test.ts` and `test/feed.test.ts`: the text form, both ways, and the row mapping.

## Lessons

- A write that changes nothing takes no seq, so seqs stay dense and a wake for it costs nothing.
- Collapse on read: a replay is a snapshot with each key at its latest seq, so it cannot be gap-checked. The
  cursor comes from the snapshot's head, never from the highest seq seen.
- Two seq spaces never mix. An epoch travels with every cursor and frame; a reset or a drop starts or ends a
  space, and a frame from another epoch is dropped.
- A position that never moves (`pos`) and a revision per key (`rev`) let a reader order and deduplicate
  without the seq of every past write.
- A delta is live only. Its rev tells a reader whether it holds the base; after a reconnect the full value
  arrives and only the unseen suffix is delivered, so streamed text never doubles.
- A replay page always carries at least one entry, or one oversized entry stalls the stream.
- A hub that receives a hint re-reads from its own cursor; trusting the hint's payload loses writes when a
  notification is dropped. A local announce that finds the hub behind re-reads first.
- A slow subscriber is dropped rather than buffered without bound; the others keep their pace.
- Truncation needs a floor, so a reader behind it is reset instead of silently missing entries, and a dropped
  scope stays dropped instead of reviving on its next write. Pruning a key must not restart its rev: a reader
  that still holds the key would drop its next value as old.
- A reader that skips a change because a snapshot will restate it must not move its cursor past that change.
- An upgrade may rename a type, so an old body's type is judged after the upgrade, not before.
- A flush hook that is already running is waited for, not skipped; only the hook's own writes may pass it.
- Producers number their batches, so a retried push lands once.
