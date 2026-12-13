# @keel-kit/event-log-postgres

## Purpose

event-log's store and wakeups on Postgres. The head row, the entries and the producers live in tables the
app names. `pgLogStore` runs every call in a transaction of the app's row-level-security scope, and
`writeInTx` lands a batch inside a transaction the caller owns, so a log write commits or rolls back with
the app's own rows. Every write that takes seqs sends `pg_notify` with `{scope, seq}` at commit, and
`pgWakeups` turns those notifications into the hub's wakes over the app's one shared pg-kit Listener. The
package runs on Node.

## Install

```sh
pnpm add @keel-kit/event-log-postgres @keel-kit/event-log @keel-kit/pg-kit @keel-kit/base @keel-kit/result @keel-kit/log pg @types/pg
```

Pin exact versions in applications. `@types/pg` is a peer because the declarations reach pg's types, which pg
does not ship; a JavaScript app can leave it out. Available once keel's packages are published. Node 22.18 or newer.

| Entry | Platform | What |
|---|---|---|
| `@keel-kit/event-log-postgres` | node | `PgLogNames`, `logMigration`, `writeInTx`, `pgLogStore`, `pgWakeups`, `pruneAll`, `readHead` |

## API

```ts
interface PgLogNames { schema: string; entries: string; heads: string; producers: string; channel: string }   // app-chosen
function logMigration(n: PgLogNames, o: { id: string; rls?: { setting: string; roles: readonly string[] } }): Migration;
function writeInTx<B extends TypedBody>(tx: Queryable, n: PgLogNames, cfg: StoreConfig<B>, scope: string,
  writes: readonly Write<B>[], o?: WriteOptions): Promise<WriteOutcome<B>>;
interface PgLogStoreOptions<B> extends StoreConfig<B> { names: PgLogNames; logger?: Logger;
  runInScope<T>(scope: string, mode: "read" | "write", fn: (tx: Queryable) => Promise<T>): Promise<T>;
  rls?: { setting: string } }   // the setting runInScope sets to the scope; checked on every call
function pgLogStore<B extends TypedBody>(o: PgLogStoreOptions<B>): LogStore<B>;
function pgWakeups(o: { listener: Listener; channel: string }): Wakeups;
function pruneAll(q: Queryable, n: PgLogNames, o: { olderThanMs: number; batch: number }): Promise<{ removed: number; scopes: number }>;
function readHead(q: Queryable, n: PgLogNames, scope: string): Promise<Head>;
interface LogNotice { scope: string; seq: number; reset?: true }   // the notification payload, as JSON
```

**Tables.** `logMigration` builds a pg-kit Migration (through `defineMigration`) that creates:

- `heads`: `scope` (primary key), `epoch`, `seq`, `floor`, `size`, `gone_at`. Every writer locks the scope's
  row first, so writes to one scope run one at a time and commit in seq order, and other scopes never wait.
- `entries`: `scope`, `seq`, `pos`, `key`, `rev`, `field`, `at` (timestamptz), `v`, `body` (jsonb), `removed`,
  and `type`, generated from `body ->> 'type'`, so an app can query entries by type. Primary key
  `(scope, seq)`, a unique index on `(scope, key)` where `key` is not null, and an index on `(scope, pos)`.
- `producers`: `scope`, `producer`, `last_batch`, `seen_at`, primary key `(scope, producer)`.

With `rls`, each table gets ENABLE and FORCE ROW LEVEL SECURITY, so the table owner is held to it too, and a
policy for the listed roles: a row is visible and writable only when its `scope` equals
`current_setting(setting, true)`. `setting` is a dotted custom setting such as `app.scope`. Names follow
pg-kit's identifier rule, and a bad name throws InvariantError. Every name is quoted in SQL, so a reserved
word such as `user` or `order` works as a name. `entries` may have at most 53 bytes and `heads` and
`producers` at most 57, because index and policy names are derived from them.

**What Postgres can store.** These are event-log's own store rules (`checkName`, `checkScope`, `checkWrites`,
`checkWhole`, `checkFinite`, `MAX_NAME_BYTES`), imported here, so every store refuses the same input. A
scope, a key and a producer id are non-empty strings of at most 1024 bytes in UTF-8, because each is a column
of a btree index and Postgres refuses an index row over 2704 bytes. They and every string in a body, property names and an extend's field included, may not hold
U+0000 or a lone surrogate, which Postgres text and jsonb cannot hold. Read and prune bounds (`after`,
`beforePos`, `before.seq`) are whole numbers, and `before.at` and `olderThanMs` are finite. Anything else
throws InvariantError before any SQL runs; every store method reports it as a rejected promise.

**Writes.** The writer rules are event-log's `planWrites`. A write locks the head row (creating it on a scope's
first write), checks `gone` and the producer's last batch, loads the stored rows of the batch's keys, plans,
and stores the result. A pure extend of a key, which becomes a delta, is stored by concatenating the new text
onto the stored field in SQL (`jsonb_set`), so the growing value is never sent back to the database. The
head, the producer's batch and the notification go out in one statement at the end. An empty batch with a
producer takes no seq and records the batch. Times come from `StoreConfig.clock` (epoch ms) and are stored
exactly as timestamptz; they never come from the database's `now()`.

**writeInTx** never begins, commits or rolls back: the seqs, the producer's batch and the notification exist
only if the caller commits. Call it last in a short transaction, after `sink.prepare()`, and hand the outcome
to `sink.announce()` after the commit. Run it at READ COMMITTED. Under REPEATABLE READ or SERIALIZABLE a
concurrent writer to the scope makes it fail with 40001, and the caller retries the transaction.

**runInScope** is the app's transaction for one scope. `"read"` should be REPEATABLE READ READ ONLY (pg-kit's
`withSettings` with `snapshot`), so a page and its head come from one snapshot. `"write"` should be READ
COMMITTED. pgLogStore always needs one, with or without row-level security.

```ts
// Tables with row-level security: the scope as the policy's setting, also given as `rls`.
const store = pgLogStore({ names, clock, versionOf, rls: { setting: "app.scope" },
  runInScope: (scope, mode, fn) =>
    withSettings(pool, { "app.scope": scope }, fn, mode === "read" ? { snapshot: true } : undefined) });

// Tables without row-level security: the same transaction with no settings.
const plain = pgLogStore({ names, clock, versionOf,
  runInScope: (_scope, mode, fn) =>
    withTransaction(pool, fn, mode === "read" ? { snapshot: true } : undefined) });
```

A runInScope whose setting names another scope, or none, is a bug the policies cannot report: reads see an
empty scope at seq 0. With `rls`, every call first reads the setting in its transaction (one more round trip)
and throws InvariantError when it is not the call's scope. Without it, a write the policy refuses throws
InvariantError, with the database's 42501 error as its cause.

**Epochs.** A scope never written reads empty at seq 0. Its epoch is derived from the cluster's system
identifier (drawn by initdb, read through `pg_control_system()`, which every role may call), the database's
oid, the heads table's oid, its storage file (relfilenode) and the scope, so every process agrees on it
before the first write creates the row, and the row keeps it. A new cluster, a database created from
another as its template, a recreated table or a TRUNCATE of the log's tables gives every scope a new epoch,
so a cursor from before the wipe reads as a reset. A table rewrite such as VACUUM FULL changes the
epoch of scopes never written, which their readers see as a reset of an empty scope. Never delete head rows:
the epoch of a scope whose row was deleted comes back, and a cursor from before would skip the new entries.
Empty a scope with resetScope, retire it with dropScope, or wipe the whole log with TRUNCATE. resetScope draws
a new epoch from `StoreConfig.newEpoch`, or from base's system randomness through `randomEpoch`.

**Pruning.** A pruned append is deleted. A pruned keyed entry keeps its row with `body` null, holding the
key's rev and pos and, in `removed`, whether it was a tombstone, until the key lands again. Reads, windows
and `size` skip those rows. prune and pruneAll lock the head rows first and change floor and size only by
the rows they actually removed. `pruneAll` prunes entries older than `olderThanMs`, `batch` scopes per
statement, and removes producer rows idle as long, so producer ids must be unique per run. It measures age
against the database clock, read once per call: the store's injected clock and the database must agree in
production. Under RLS it needs a role that bypasses it (BYPASSRLS, a superuser, or the tables' owner
where they are not FORCEd), because it reads every scope. A role that a policy holds on any of the log's
tables, such as the app role, gets InvariantError before anything is pruned, instead of a prune that sees no
scope and removes nothing. Register it as a periodic lifecycle task.

**Notifications.** A commit that took seqs sends `{"scope":…,"seq":…}` on the channel. resetScope and
dropScope send `{"scope":…,"seq":0,"reset":true}`, and pgWakeups wakes the hub with an unbounded seq for
it, so a hub in another process re-reads, sees the new epoch or the gone flag and closes its subscribers.
The scope limit keeps every payload under Postgres's 8000-byte limit.

**Start order.** Start the hub (which starts pgWakeups and registers the log's channel) before starting the
app's Listener. pg-kit's Listener LISTENs on every channel registered before its start resolves, but a
channel added to a running Listener is LISTENed without waiting, so a notification committed in that gap is
lost until the scope's next write.

## Seams

None owned. Injected: `runInScope` (the app's RLS transaction), `PgLogNames`, the pg-kit `Listener`,
`StoreConfig` (`clock`, `versionOf`, `newEpoch`) and `logger?: Logger`.

## Testing

Database tests are `test/*.db.test.ts`. They run in this package's Vitest project, whose globalSetup is
pg-test's `createGlobalSetup` with the fixture logs migrated into the template. The server comes from
`KEEL_PG_TEST_URL`, or from a container of pg-test's pinned image.

- `conformance.db.test.ts` runs event-log's reader, store and hub contracts as a login role held to
  row-level security. The reader contract writes through `writeInTx` in transactions the test owns. The hub
  runs on real notifications: settle() waits until as many wakes have arrived as notifying commits were
  made, a lost remote write goes to a channel nobody listens on, and reconnect() terminates the listener's
  backend.
- `postgres.db.test.ts` covers the following:
  - writeInTx rolls back with the caller, leaving no seq, producer batch or notification;
  - writeInTx works through `fromDrizzle` and `fromKysely`;
  - announce fans out before the notification arrives, and the later wake is a no-op;
  - writers released together on a barrier commit in seq order;
  - extend concatenates in SQL and sends only the new text;
  - RLS hides other scopes and refuses writes to them, and FORCE holds the table owner (a role named by no
    policy sees no row under FORCE and every row without it);
  - the store also runs on tables without RLS, as the app role, with no scope setting;
  - a killed listener backend makes the hub re-read writes whose notifications it never heard;
  - pruneAll raises floors, keeps pruned keys' rev and pos, and drops idle producers;
  - pruneAll as the app role held to row-level security, even inside one scope's transaction, throws
    InvariantError and prunes nothing;
  - resetScope and dropScope take the epoch from `newEpoch` and log `event_log.pg.reset` and
    `event_log.pg.drop`;
  - a TRUNCATE gives every scope a new epoch;
  - a database created from another as its template, which repeats the heads table's oid and storage file,
    gives scopes new epochs;
  - a runInScope whose setting names another scope or none throws InvariantError, on every call with `rls`
    and on writes without it;
  - a scope, a key and a producer id at the byte limit, as incompressible text, are stored;
  - names that are reserved words work.
- Unit tests check the name rules, the migration refusals, the notice format and pgWakeups over a fake
  Listener, and that every refusal of text or numbers Postgres cannot take is an InvariantError raised before
  any SQL. Pages are cut and producer batches judged by event-log's shared store rules (`takePage`,
  `checkPageLimits`, `checkProducer`, `isDuplicateBatch`), tested there.
- `test/fixtures/log-migration.sql` is logMigration's output for the fixture names, with RLS, and the file to
  lint with Squawk in CI (ci-workflows' node-gate `squawk` input). A unit test holds it equal to the generated
  SQL. It passes Squawk 2.75.0 with `--assume-in-transaction` and the rules `require-lock-timeout` and
  `require-statement-timeout` excluded. pg-kit's runner sets both timeouts for every migration.

## Lessons

- Times come from the injected clock, never from the database's `now()`, so every store agrees with the
  contract. They are bound as epoch ms and stored as `'epoch' + ms * interval '1 millisecond'`, which is
  exact to the microsecond.
- `UPDATE heads SET seq = seq + 1 RETURNING` finds no row for a scope that was never written. The first write
  inserts the head row with `ON CONFLICT DO NOTHING` and then locks it. The epoch for that row has to be one
  that every reader could already have seen, or a reader that saw the empty scope would take the first write
  for a reset.
- Under READ COMMITTED a statement that waited for a row lock sees only that row's newest version. The rest
  of the statement still uses its old snapshot. So the producer check and the key loads run as statements
  after the head lock, never folded into the locking query.
- Register the log's channel on the Listener before starting it. `Listener.listen` on a started listener
  sends LISTEN without waiting, and a notification committed before that LISTEN takes effect is lost.
- A JavaScript string can hold what Postgres cannot: U+0000 fails in text and in jsonb, and a lone
  surrogate fails jsonb input or is silently replaced by U+FFFD on its way into text. A scope of a few
  kilobytes fits a notification but not a btree index. Checking these before the SQL turns a
  database error, on writes the in-memory store accepts, into the InvariantError of a caller's bug.
- Every app-given name is quoted: pg-kit's identifier rule admits reserved words, which break unquoted SQL.
- An epoch derived from a table's oid survives a TRUNCATE, which keeps the oid; the storage file does not.
- The oid and storage file alone repeat across clusters: a fresh cluster that runs the same migrations
  hands out the same numbers, and a database copied as a template keeps them, so a cursor kept across a
  rebuild resumed in the new seq space and skipped entries. The cluster's system identifier and the
  database's oid tell them apart.
- Measured on a development machine (Postgres 17 in Docker, load average about 11), with the store over a
  pool as the RLS-scoped role:
  - an append write took 1.7 to 2.5 ms at p50 and 2.8 to 3.5 ms at p99 (n = 200);
  - an extend write took 2.8 to 3.0 ms at p50 and about 4.1 ms at p99 (n = 200);
  - a remote write took 3.4 to 3.8 ms from write to the subscriber's frame at p50;
  - terminating the listener's backend fired onReconnect after 7.9 to 9.2 ms at p50 and at most 12.4 ms,
    with a backoff of 10 to 50 ms;
  - three writes made during the outage all reached the subscriber within 9 to 11 ms at p50 and at most
    14.6 ms, with nothing missed in 10 rounds.
