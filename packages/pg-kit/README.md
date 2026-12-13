# @keel-kit/pg-kit

## Purpose

The Postgres runtime for a Node service. It provides guarded pools, connect with retry, transaction-local
settings for row-level security, a typed check that the service runs as its unprivileged runtime role,
advisory locks, the one LISTEN implementation, ORM adapters to the `Queryable` seam, a migration runner
under an advisory lock with pluggable appliers, schema-per-tenant planes migrated on open, and role and
grant bootstrap from one role list with a password-free manifest. Table, schema, setting, channel, role
and lock names always come from the app.

## Install

```sh
pnpm add @keel-kit/pg-kit @keel-kit/base @keel-kit/log @keel-kit/result pg @types/pg zod
pnpm add drizzle-orm   # only for fromDrizzle in @keel-kit/pg-kit/orm
pnpm add kysely        # only for fromKysely in @keel-kit/pg-kit/orm
```

Pin exact versions in applications; inside keel the `@keel-kit/*` packages, `pg` (8.x), `@types/pg` (8.x)
and `zod` are caret peers. `pg` ships no declarations of its own, so pg-kit's declarations import `Pool`,
`Client` and the rest from `@types/pg`, which is a peer for that reason: without it, `tsc` stops with
TS7016 inside pg-kit's `.d.ts` files. A JavaScript app can leave it out. `drizzle-orm` (0.45) and `kysely` are optional peers: `./orm`
imports neither, not even for types (it describes what it needs with its own small interfaces, which the
real ORM types satisfy), and loads kysely on the first `fromKysely` query, so an app that uses one never installs the other.
drizzle-orm 0.45 ships declaration files for its other dialects that import packages an app on Postgres
does not install (`gel` among them), so under `skipLibCheck: false` they fail to typecheck; an app that
installs drizzle-orm sets `skipLibCheck: true`. pg-kit's own declarations pass either way, `./orm`'s in an
app with only kysely or only drizzle-orm installed included. Available once
keel's packages are published. Node 22.18 or newer.

| Entry | Platform | Imports |
|---|---|---|
| `@keel-kit/pg-kit` | node | `pg`, `@keel-kit/base`, `@keel-kit/log`, `@keel-kit/result`, `zod`, `node:crypto` |
| `@keel-kit/pg-kit/orm` | node | `@keel-kit/result`; `kysely` (optional peer) on first use |
| `@keel-kit/pg-kit/listen` | node | `pg`, `@keel-kit/base`, `@keel-kit/log`, `@keel-kit/result` |
| `@keel-kit/pg-kit/migrate` | node | `pg`, `@keel-kit/base`, `@keel-kit/log`, `@keel-kit/result`, `zod`, `node:fs`, `node:crypto` |
| `@keel-kit/pg-kit/plane` | node | `pg`, `@keel-kit/log`, `@keel-kit/result`, `node:crypto` |
| `@keel-kit/pg-kit/roles` | node | `pg`, `@keel-kit/result`, `zod` |

`Queryable`, `ScopeSettings` and `lockKeyFor` live only in the root; `Migration` and `Applier` only in
`./migrate`. No entry re-exports another's names.

## API

### Root

```ts
interface Queryable { query<R = Record<string, unknown>>(text: string, params?: unknown[]): Promise<{ rows: R[]; rowCount: number | null }> }
interface PoolOptions { url: string; applicationName: string; max: number; connectionTimeoutMs?: number /* 10 000 */;
  idleTimeoutMs?: number; statementTimeoutMs?: number; searchPath?: readonly string[]; logger?: Logger }
function createPool(o: PoolOptions): Pool;
function guardPool<P extends { on(e: "error", fn: (e: Error) => void): unknown }>(pool: P, logger?: Logger): P;
const ConnectFailures: Failures<{ timeout: { attempts: number } }>;
type ConnectFailure = FailureOf<typeof ConnectFailures>;
function connectWithRetry(url: string, o: { timeoutMs: number; clock: Clock; random: Random; backoff: BackoffPolicy }): Promise<Result<Client, ConnectFailure>>;
type ScopeSettings = Readonly<Record<string, string>>;
function settingsStatement(s: ScopeSettings): { text: string; values: string[] };
const SERIALIZABLE_BACKOFF: BackoffPolicy;   // { baseMs: 20, maxMs: 1_000, jitter: "equal" }
interface SerializableOptions { retries: number; backoff?: BackoffPolicy /* SERIALIZABLE_BACKOFF */; clock: Clock; random: Random }
interface TransactionOptions { snapshot?: true; serializable?: SerializableOptions }
function withSettings<T>(pool: Pool, s: ScopeSettings, fn: (tx: PoolClient) => Promise<T>,
  o?: TransactionOptions): Promise<T>;
function withTransaction<T>(pool: Pool, fn: (tx: PoolClient) => Promise<T>, o?: TransactionOptions): Promise<T>;
function currentSetting(q: Queryable, name: string): Promise<string | undefined>;
function xactLock(tx: Queryable, key: bigint): Promise<void>;
function lockKeyFor(namespace: string): bigint;
const ROLE_PROBLEMS: readonly ["wrong_user", "superuser", "bypasses_rls", "owns_relations", "member_of_owner"];
type RoleProblem = (typeof ROLE_PROBLEMS)[number];
const RoleFailures: Failures<{ role_invalid: { problems: { kind: RoleProblem; detail: string }[] } }>;
type RoleFailure = FailureOf<typeof RoleFailures>;
function checkRuntimeRole(q: Queryable, o: { expected: string; ownerRole: string }): Promise<Result<void, RoleFailure>>;
const MAX_IDENTIFIER_BYTES: 63;
function checkIdentifier(name: string, what: string, maxBytes?: number /* 63 */): string;
function checkUnreserved(name: string, what: string, maxBytes?: number /* 63 */): string;
function quoteIdentifier(name: string, what: string): string;
function qualifiedName(name: string, what: string): { schema?: string; table: string };
function errorText(e: unknown): string;
```

- **Queryable** is the one query seam. A pg `Pool`, `PoolClient` or `Client` satisfies it, and `./orm` adapts
  an ORM transaction to it. Rows come back as pg parses them: `BIGINT`, `NUMERIC` and `count(*)` as strings,
  `TIMESTAMPTZ` as `Date`. Cast in SQL (`count(*)::int`) or convert at your adapter.
- **createPool** sets `application_name`, a checkout wait of 10 s by default (never unbounded: a stuck wave
  of requests would otherwise hold the whole service), an optional server `statement_timeout`, and an
  optional `search_path` sent in the startup packet, so no `SET` can race a checkout. It guards the pool
  with `guardPool`. Entries of `searchPath` are lower-case identifiers.
- **guardPool** guards a pool or client, `createPool`'s or one built elsewhere, so that an error on an idle
  connection (a restart, an idle timeout, `pg_terminate_backend`) or on a checked-out connection between
  queries is logged and never crashes the process. It adds an `error` listener to the target, logging
  `pg.pool.idle_error` at warn, and on a pool it gives every client the pool opens from then on a listener
  of its own, logging `pg.client.error` at debug. Call it before the first checkout: clients a pool opened
  earlier stay unguarded.
- **connectWithRetry** opens one `Client` through base `retry` under `backoff`. **Its one failure is
  `timeout`, whatever stopped the connects: a wrong password also ends as `timeout`. Alert on the cause,
  not the kind**: the cause is the last connect error, and the message ends with it as
  `"<SQLSTATE>: <message>"`, so a wrong password reads `timeout` with cause code `28P01`. `timeoutMs`
  bounds each connect on the clock. Every failure is retried, refusals and authentication errors
  included: under password authentication a role its operator has not yet created answers `28P01` exactly
  as a wrong password does, and a server that is starting refuses like one that is down. `attempts` counts
  every connect made, the first included. Without `maxAttempts` it never gives up. The caller owns the client: attach an
  error listener (`guardPool(client, logger)`) and end it. `BackoffPolicy` comes from base; `jitter` is
  required:

  ```ts
  const connected = await connectWithRetry(env.DATABASE_URL, {
    timeoutMs: 5_000, clock: systemClock(), random: systemRandom,
    backoff: { baseMs: 200, maxMs: 5_000, jitter: "full", maxAttempts: 10 },   // factor defaults to 2
  });
  ```
- **settingsStatement** returns one statement that sets every entry transaction-locally:
  `select set_config($1, $2, true), set_config($3, $4, true)` with the names and values bound. Names are
  dotted custom settings (`app.account_id`); a built-in name such as `role`, an empty value or an empty map
  is a bug and throws `InvariantError`.
- **withSettings** runs `fn` in one transaction on one pooled connection with the settings as its first
  statement, so row-level security sees them and nothing leaks to the next borrower. It commits when `fn`
  resolves and rolls back and rethrows when it throws. `snapshot` makes it `REPEATABLE READ READ ONLY`.
  `serializable` makes it `SERIALIZABLE` and runs `fn` again, up to `retries` more times, on `40001` or
  `40P01`; `fn` must be safe to repeat. Before each retry it returns the connection and pauses on `clock`
  for base's `backoffDelay` under `backoff`, numbering the runs from 1 (default `SERIALIZABLE_BACKOFF`:
  a ceiling of 20 ms doubling to 1 s, equal jitter, so each pause is at least half its ceiling). A
  `backoff` with `maxAttempts` is a bug: `retries` is the budget. When the last run fails too, its error
  is rethrown. Both options together give `SERIALIZABLE READ ONLY`.
- **withTransaction** is withSettings without settings, for tables without row-level security: the same
  transaction, options, retry, rollback and connection handling. withSettings still refuses an empty map,
  so a forgotten scope on RLS tables stays a bug rather than a transaction that sees no rows.

  The pause is there because a retry that starts while the winning transaction is still committing, past
  its serialization check but not yet visible, meets the same conflict again; on a disk with real `fsync`
  that window is the commit's flush. Choose `retries` so that the guaranteed pauses outlast your slowest
  commit: under the default they add up to at least 10, 30, 70, 150 and 310 ms after 1 to 5 retries. Use
  3 where commits finish within about 50 ms and 4 or more where they can take 100 ms.
  ```ts
  await withSettings(pool, { "app.account_id": id }, transfer, {
    serializable: { retries: 4, clock: systemClock(), random: systemRandom },
  });
  ``` A connection whose rollback failed, or that reported an error while checked out,
  is destroyed instead of returned.
- **currentSetting** reads a setting in the current transaction or session; unset and empty are `undefined`.
- **xactLock** takes `pg_advisory_xact_lock(key)`, released at commit or rollback. **lockKeyFor** derives a
  stable key from a namespace: the first 8 bytes of its SHA-256 as a signed 64-bit integer.
- **checkRuntimeRole** reports every problem at once: the connection is not `expected`, is a superuser, has
  `BYPASSRLS`, owns a relation in this database (an owner skips row-level security unless it is forced), or
  is a member of `ownerRole` (directly or indirectly). Call it at boot and refuse to serve on `role_invalid`.
  The `owns_relations` detail names at most 10 relations and counts the rest (`and 41 more`).
- **Identifier checks** are the rules pg-kit applies to every name it puts into SQL, exported so a package
  that interpolates app-given names (tables, schemas, roles, databases) applies the same ones instead of a
  copy. `checkIdentifier` accepts lower-case ASCII letters, digits and underscores, not starting with a
  digit, of at most `maxBytes` (63, `MAX_IDENTIFIER_BYTES`, beyond which Postgres truncates; pass fewer when
  you append to the name), and returns the name unchanged. Anything else, quotes, dots, spaces, upper case
  and non-ASCII look-alikes included, is a bug and throws `InvariantError`; the message names `what` and the
  rule but never the rejected text, so it is safe to log. A `maxBytes` outside 1 to 63 is a bug too.
  `checkUnreserved` also refuses names starting with `pg_`, which Postgres reserves for roles and schemas.
  `quoteIdentifier` checks and wraps the name in double quotes; it never escapes, because a name that would
  need escaping is refused. `qualifiedName` splits `table` or `schema.table` into checked parts.
- **errorText** describes a thrown value in one line: `"<SQLSTATE>: <message>"` for a pg error, the message
  otherwise. Migration results and connect failures use the same form.

  ```ts
  const t = `${quoteIdentifier(names.schema, "the log schema")}.${quoteIdentifier(names.entries, "the entries table")}`;
  await q.query(`select count(*)::int as n from ${t} where scope = $1`, [scope]);
  ```

### ./orm

```ts
interface DrizzleQuery { getSQL(): unknown }                                    // Drizzle's SQL
interface DrizzleExecutor { execute(query: DrizzleQuery | string): PromiseLike<unknown> }   // a Drizzle database or transaction
interface DrizzleSqlTag { (strings: TemplateStringsArray, ...params: unknown[]): DrizzleQuery; param(value: unknown): unknown }
interface KyselyCompiledQuery { readonly sql: string; readonly parameters: readonly unknown[]; readonly query: unknown; readonly queryId: unknown }
interface KyselyQueryResult<R> { readonly rows: R[]; readonly numAffectedRows?: bigint }
interface KyselyCompilable { compile(): KyselyCompiledQuery }
interface KyselyExecutor { executeQuery<R>(query: KyselyCompiledQuery | KyselyCompilable): Promise<KyselyQueryResult<R>> }   // a Kysely instance or transaction
function fromDrizzle(tx: DrizzleExecutor, sqlTag: DrizzleSqlTag): Queryable;   // pass drizzle-orm's `sql`
function fromKysely(db: KyselyExecutor): Queryable;
```

Code written against `Queryable` joins the caller's ORM transaction and rolls back with it. The interfaces
are the shapes the adapters use, written here so the declarations import neither ORM: Drizzle's `sql` and
databases and Kysely's instances and transactions satisfy them, and a handle of the other ORM does not.
An executor's parameter names every shape the ORM's own method takes, so the signatures match; the adapters
pass only a `sql` result and a compiled query.
`fromDrizzle(tx, sql)` turns each `$n` into a bound parameter through `sql.param`, so an array stays one
array parameter; a placeholder may repeat, and one without a parameter is a bug. `$n` inside a string literal
or a dollar-quoted body is read as a placeholder too: pass such text as a parameter. `fromKysely(trx)` runs a
raw compiled query; its `rowCount` is the affected-row count of an `INSERT`, `UPDATE`, `DELETE` or `MERGE` and
the number of rows otherwise.

### ./listen

```ts
interface Listener { listen(channel: string, fn: (payload: string) => void): Cancel; onReconnect(fn: () => void): Cancel;
  start(): Promise<void>; stop(): Promise<void> }
interface ListenerOptions { directUrl: string; applicationName: string; backoff: BackoffPolicy; clock: Clock; random: Random;
  connectTimeoutMs?: number /* 10 000 */; logger?: Logger }
function createListener(o: ListenerOptions): Listener;
```

One dedicated connection with TCP keep-alive, on a direct or session-pooled URL. The first handler of a
channel `LISTEN`s and cancelling the last one `UNLISTEN`s; channels may be added before or after `start`, and
names are 1 to 63 bytes, quoted as given. `start` resolves once the first connection listens on every
channel, however long that takes; bound it with base `withTimeout` if boot must not wait. A lost
connection (an error, a backend kill, a server restart) is replaced through base `retry` under `backoff`,
each connect bounded by `connectTimeoutMs`; when the policy's attempts are spent the listener waits
`backoff.maxMs`, logs `pg.listen.retry_exhausted` and starts over. A short backoff fails many times a
minute while the database is down, so of one outage's failed connects only the 1st, 2nd, 4th, 8th and so on
log `pg.listen.connect_failed` at warn (with `failures`, the count so far) and the rest at debug;
`pg.listen.connected` reports `afterFailures`. After every channel is listened on again,
the `onReconnect` handlers run: a notification sent while nothing listened is lost, so a consumer re-reads its
source there. A notification is only a hint. A throwing handler is logged and does not stop the others.

### ./migrate

```ts
interface Migration { id: string; sql: string; transactional: boolean; checksum: string }
const NO_TRANSACTION_MARKER: "-- migrate: no-transaction";
function defineMigration(o: { id: string; sql: string }): Migration;
function sqlDir(dir: URL): Migration[];
interface Applier { name: string; pending(c: Queryable): Promise<string[]>;
  apply(c: ClientBase, o: { lockTimeout: string; statementTimeout: string }): Promise<string[]>; drift?(c: Queryable): Promise<string[]> }
function ledgerApplier(o: { migrations: readonly Migration[]; ledger: string }): Applier;
function callbackApplier(o: { name: string; pending: Applier["pending"]; apply(c: ClientBase): Promise<string[]> }): Applier;
type MigrateResult = { status: "applied"; ids: string[] } | { status: "current" } | { status: "lock_wait_exceeded" }
  | { status: "failed"; applier: string; id?: string; error: string; applied: string[]; invalidIndexes: string[] } | { status: "drift"; ids: string[] };
interface MigrateOptions { connection: { directUrl: string } | { client: ClientBase }; lockKey: bigint; appliers: readonly Applier[];
  lockWaitMs: number; lockTimeout: string; statementTimeout: string; clock: Clock; logger?: Logger }
function runMigrations(o: MigrateOptions): Promise<MigrateResult>;
const PendingFailures: Failures<{ pending: { applier: string; ids: string[] } }>;
type PendingFailure = FailureOf<typeof PendingFailures>;
function waitForMigrations(o: { q: Queryable; appliers: readonly Applier[]; timeoutMs: number; clock: Clock }): Promise<Result<void, PendingFailure>>;
function invalidIndexes(q: Queryable): Promise<string[]>;
```

- **Migrations** are forward-only. `defineMigration` normalises line endings to LF, marks a migration whose
  first line is `-- migrate: no-transaction`, and computes `checksum`, the SHA-256 hex of the normalised text.
  `sqlDir(new URL("./migrations/", import.meta.url))` reads the `.sql` files directly in a folder in byte
  order of their names, the id being the name without `.sql`; a missing folder is a bug. A no-transaction
  migration with a second statement is a bug too, refused by `defineMigration` (and so by `sqlDir`) with
  `InvariantError` before anything runs; a `;` inside a comment, a quoted string or name, or a
  dollar-quoted body ends nothing, and text with `BEGIN ATOMIC` is not judged.
- **ledgerApplier** records applied ids and checksums in a ledger table (`table` or `schema.table`, created on
  first apply). A transactional migration and its ledger row commit in one transaction, under `SET LOCAL`
  timeouts. A no-transaction migration runs alone under session timeouts and then gets its row; it must hold
  exactly one statement, because several statements in one call run as one implicit transaction. Its
  `drift` lists applied ids whose recorded checksum differs. `pending` only reads: a role that runs it (a
  service calling `waitForMigrations`) needs `USAGE` on the ledger's schema and `SELECT` on the ledger, and
  until then the check fails with `42501: permission denied for schema …`. The first apply creates the
  ledger and its schema, so grant after the first migration (`applyGrants` with `tables: "select"`);
  `defaultsFrom` naming the migrating role covers what it creates later. A ledger's schema may not start with `pg_`.
- **callbackApplier** wraps another migration system (an ORM migrator, a job queue's installer) so it runs
  under the same lock, with the timeouts set on the session. When the migrator throws, a transaction it left
  open or aborted is rolled back, the session timeouts are put back, and the migrator's own error is the one
  reported.
- **runMigrations** opens its own connection from `directUrl` (ended afterwards) or uses a given client that
  runs nothing else meanwhile. Either must be direct or session-pooled. It takes the session advisory lock
  `lockKey`, trying every 100 ms on the clock for at most `lockWaitMs` (0 tries once), then checks every
  applier for drift and applies nothing if any drifted, then applies each applier's pending ids in order.
  The result: `applied` with every id, `current` when nothing was pending, `lock_wait_exceeded`, `drift` with
  the drifted ids, or `failed` with the applier's name (`""` when the connection or the lock failed, before
  any applier ran or at the unlock), the failed id when known, the error as `"<SQLSTATE>: <message>"`,
  `applied`, and every `INVALID` index in the database, read by `invalidIndexes`.
- **A failed run may have changed the schema.** Migrations commit one by one, so `failed.applied` lists, in
  order, every id this run committed before the failure: earlier appliers' ids and those the failing
  applier applied before its failed one (read back from its `pending`; when that read fails too, `id` is
  absent and only earlier appliers' ids are listed). The failing applier's share is also logged as
  `pg.migrate.applied`, and `pg.migrate.failed` carries `applied`. A failed unlock after a successful run
  lists the run's ids. Fix the failed migration and run again: only what is still pending runs.
- A transaction that a failing applier left open or aborted is rolled back before anything else runs, so a
  given client gets its settings back, ends outside any transaction and has the lock released. When the
  unlock fails all the same (the connection broke), the result is `failed` with applier `""` and the caller
  ends that client. A `lockKey` outside int64, a `lockWaitMs` that is not a whole number >= 0, or two
  appliers with one name is a bug and throws `InvariantError` before any connection is opened, as in
  `xactLock`. The status union is domain data, not a failure.
- **waitForMigrations** is for a service that starts beside the process that migrates: it checks at once and
  then every second on the clock until no applier has pending ids, or returns `pending` naming the first
  applier still pending after `timeoutMs`. A check that throws counts as pending and becomes the cause.
- **invalidIndexes** lists every index marked `INVALID` in the database, in every schema, as
  `schema.index` with each part quoted only where it needs quoting (as `quote_ident` does), in name order.
  The name is schema-qualified whatever the `search_path`, so a plane's index reads the same in every report
  and can be dropped as written. It is the query behind `failed.invalidIndexes`, exported for drift checks
  (`@keel-kit/pg-test/drift` re-exports it). An index a `CREATE INDEX CONCURRENTLY` is still building is
  `INVALID` too until the build ends, so run the check when no migration is running. A failed query rejects.

```ts
const result = await runMigrations({
  connection: { directUrl: env.OWNER_URL }, lockKey: lockKeyFor("app-migrations"),
  appliers: [ledgerApplier({ migrations: sqlDir(new URL("./migrations/", import.meta.url)), ledger: "meta.migrations" })],
  lockWaitMs: 60_000, lockTimeout: "5s", statementTimeout: "15min", clock: systemClock(), logger,
});
if (result.status !== "applied" && result.status !== "current") process.exit(1);
```

### ./plane

```ts
function schemaNameFor(prefix: string, id: string): string;
function ensureSchema(q: Queryable, schema: string): Promise<void>;
interface PlaneOptions { admin: Pool; schema: string; appliers(schema: string): readonly Applier[]; lockWaitMs: number;
  lockTimeout: string; statementTimeout: string; clock: Clock; logger?: Logger }
function openPlane(o: PlaneOptions): Promise<MigrateResult>;
```

- **schemaNameFor** gives `<prefix>_<id>` with the id lower-cased and every character outside `[a-z0-9]`
  replaced by `_`. A name longer than 54 bytes is cut to 54 and ends in `_` plus 8 hex characters of the
  mapped id's SHA-256, so it is stable and two long ids with a shared beginning stay apart. A shortened name
  is always 63 bytes and a kept one at most 54, so no id's kept name equals another's shortened one. The
  prefix is a lower-case identifier of at most 52 bytes that is not `pg` and does not start with `pg_`,
  because the name would then start with `pg_`, which Postgres reserves for schema names; anything else
  throws `InvariantError`. Ids that differ only in case or in
  replaced characters share a schema, long or short.
- **ensureSchema** runs `CREATE SCHEMA IF NOT EXISTS` and counts `23505` and `42P06` as success: two creators
  racing on the catalog fail that way, and the schema then exists. A name starting with `pg_` is a bug, as in
  `openPlane`.
- **openPlane** ensures the schema, then checks out one connection from `admin` (the owner's pool, direct or
  session-pooled), pins its `search_path` to the schema, so unqualified names in the migrations land there,
  and runs the appliers under `lockKeyFor(schema)`. Each call has its own connection, so concurrent calls for
  one schema queue on the lock and exactly one applies. The connection goes back with its `search_path`
  restored, or is destroyed when the run left it in an unknown state. A failed connection or `CREATE SCHEMA`
  is a `failed` result with applier `""`. The schema name and the run's options are checked before any
  query, as in `runMigrations`.

### ./roles

```ts
interface RoleSpec { name: string; login: boolean; password?: () => Promise<string>; secretName?: string;
  bypassRls?: boolean; memberOf?: readonly string[]; connectionLimit?: number /* -1 */ }
interface GrantSpec { role: string; schema: string; tables?: "select" | "rw" | "all"; sequences?: boolean;
  functions?: boolean; defaultsFrom?: string }
function ensureRoles(admin: Queryable, roles: readonly RoleSpec[]): Promise<{ created: string[]; altered: string[] }>;
function applyGrants(owner: Queryable, grants: readonly GrantSpec[]): Promise<void>;
interface ManifestRole { name: string; login: boolean; bypassRls: boolean; memberOf: string[]; connectionLimit: number; secretName?: string }
interface RolesManifest { version: 1; roles: ManifestRole[] }
const rolesManifestSchema: z.ZodType<RolesManifest>;
function rolesManifest(roles: readonly RoleSpec[]): RolesManifest;
```

- Production roles come from one `RoleSpec` list. The app's build writes `rolesManifest(roles)` as JSON, and
  a deploy step renders it to its operator's declarative role list. `secretName` names the secret that holds
  the password, so the manifest never carries one; `rolesManifestSchema` is strict and refuses any other key.
- **ensureRoles** creates the same roles in tests and on hosts without such an operator. It creates a missing
  role and brings an existing one in line (`LOGIN`, `NOSUPERUSER`, `BYPASSRLS`, the connection limit), then
  adds missing memberships, never removing one; a role may join one defined later in the list or one that
  already exists in the database. A `memberOf` naming a role that is in neither is a bug: it throws
  `InvariantError` before any role is created or altered. It is not one transaction otherwise: a statement
  that fails midway leaves the roles before it in place, and a second run picks up from there. A given
  password is set on every run, so a rotated secret takes effect, and does not by itself count as altered.
  A second run creates and alters nothing.
- **applyGrants** grants `USAGE` on the schema and, as asked, `SELECT`, read-write or all privileges on every
  table, `USAGE, SELECT` on every sequence and `EXECUTE` on every function; with `defaultsFrom` the same on
  objects that role creates later. Run it as the schema owner after migrations.
- Role, schema and table names are lower-case identifiers of at most 63 bytes; names starting with `pg_` are
  reserved. Anything else is a bug and throws `InvariantError`.

## Seams

- Injected: the pg `Pool`, `Client` and `ClientBase` (built by `createPool` and `connectWithRetry`, or by the
  app), `Applier` and `appliers(schema)` for planes, `Clock`, `Random` and `BackoffPolicy` from base, and
  `logger?: Logger` from log.
- pg-kit defines no seam with a fake of its own, so it has no `./testing` subpath. Its seams are pg's own
  types, and an `Applier` is only meaningful against a real server: the conformance cases run on real
  Postgres in `@keel-kit/pg-test` (see Testing). In unit tests, give `runMigrations` plain `Applier`
  objects.

Log events: `pg.pool.idle_error`, `pg.client.error`, `pg.listen.connected`, `pg.listen.lost`,
`pg.listen.connect_failed`, `pg.listen.retry_exhausted`, `pg.listen.handler_failed`, `pg.migrate.applied`,
`pg.migrate.done`, `pg.migrate.drift`, `pg.migrate.failed`, `pg.migrate.lock_wait_exceeded`,
`pg.migrate.unlock_failed`, `pg.plane.*`. No line carries a connection string. To see them, pass a logger:
`createLogger` from `@keel-kit/log/pino` (with `pino` installed) or `createJsonLogger` from `@keel-kit/log/json`
(no dependencies) writes JSON lines, and in a script or test `memoryLogger` from
`@keel-kit/log/testing/logger` keeps them in `lines`; without one nothing is written.

## Testing

Unit tests need no database:

- `test/settings.test.ts`: the settings statement, its bound values, and the bugs it refuses; `currentSetting`.
- `test/serializable-retry.test.ts`: on a scripted pool and the fake clock, each serializable retry starts
  exactly when its pause ends, growing and capped as the policy says, with no connection held meanwhile;
  default pauses stay within equal jitter of their ceilings; the last failure is rethrown once the budget
  is spent; another failure is neither paused nor retried; a `maxAttempts` or malformed policy is a bug.
- `test/lock-key.test.ts`: a recorded `lockKeyFor` value, the int64 range, and `xactLock`'s bound key.
- `test/sql-dir.test.ts`: file order, the no-transaction marker, LF-normalised checksums, a missing folder,
  and a second statement in a no-transaction migration refused while `;` in comments, quotes and dollar
  quotes is not.
- `test/plane.test.ts`: `schemaNameFor` mapping, the 54-byte boundary, a recorded truncated name, a kept name
  that cannot equal a shortened one, two long ids kept apart, the 52-byte prefix limit and its message, and
  `pg_` refused for prefixes, plane schemas and ledger schemas, and the prefix `pg` refused with the reason.
- `test/migrate-result.test.ts`: `MigrateResult` shaping on a scripted client (current, applied across
  appliers, drift before any apply, failed with applier, id and INVALID indexes, lock polling on the fake
  clock), the ids applied before a failure in the result and the log, a session an applier left aborted
  being rolled back before the id lookup and the unlock, a `callbackApplier`'s own error surviving the
  timeout restore, a failed unlock reported as `failed` with the run's ids, an out-of-range lock key refused
  before any query and before connecting, and `waitForMigrations` on the fake clock.
- `test/identifiers.test.ts`: hostile identifiers (quotes, separators, comments, upper case, non-ASCII
  look-alikes, NUL, 64 bytes) refused by every check without echoing the text, the `pg_` prefix, a smaller
  `maxBytes` and an invalid one, `qualifiedName`'s shapes, and `errorText`.
- `test/invalid-indexes.test.ts`: the `invalidIndexes` query is schema-qualified and ordered, an empty
  result, and a failed query rejecting.
- `test/roles.test.ts`: the manifest parses with its schema, carries no password, and refuses one;
  `ensureRoles` refuses a membership in a role that exists nowhere before changing anything.
- `test/guard-pool.test.ts`: an emitted pool error, and an error on a client the pool opened, are logged
  instead of thrown; `createPool`'s pg options.
- `test/connect.test.ts`: each connect to a silent server gives up exactly at `timeoutMs` on the fake clock,
  and every attempt is counted; a server answering `28P01` is retried until the attempts are spent and ends
  as `timeout` with the code in its message.
- `test/orm.test.ts`: placeholder binding through Drizzle's `sql` tag, the raw Kysely query, that both
  ORMs' types satisfy the adapters and the other ORM's handle does not, and that `src/orm.ts` imports
  neither ORM except kysely's dynamic import at its first query.

The real-Postgres cases run in the suite of `@keel-kit/pg-test` (`test/pg-kit-*.db.test.ts` there), which
depends on pg-kit, so pg-kit takes no dev dependency on it. They are:

- settings scoping without leaks across pooled connections;
- snapshot read-only, and serializable retry on `40001` with two callers held at a barrier after their first
  read, the winner's commit held 30 ms by `commit_delay` (honoured only with `fsync` on): a retry starts
  while that commit is still held, and the loser succeeds within `retries: 3`;
- `guardPool` on a `pg.Pool` built elsewhere, and `createPool`, surviving `pg_terminate_backend` of idle and
  checked-out connections;
- each role problem of `checkRuntimeRole`, and a role created by `ensureRoles` passing it;
- two runners on a barrier giving one `applied` and one `current`, with a no-transaction
  `CREATE INDEX CONCURRENTLY` among the migrations;
- `lock_wait_exceeded`, `lock_timeout` and `statement_timeout` inside a migration, the INVALID index report,
  drift applying nothing, `invalidIndexes` naming a plane's index schema-qualified under a pinned
  `search_path` and a mixed-case schema quoted, and `callbackApplier` under the same lock with a given client restored, including
  a migrator that throws inside its own transaction (its error reported, the lock released);
- ten concurrent `openPlane` calls giving one apply, with the search_path restored;
- stable `schemaNameFor` truncation accepted by the server, and the `CREATE SCHEMA` race;
- `searchPath` resolution;
- `fromDrizzle` and `fromKysely` rolling back with their transaction;
- the listener re-LISTENing every channel after a backend kill;
- idempotent `ensureRoles` and `applyGrants` with default privileges.

## Lessons

- A session advisory lock belongs to the connection that took it. Taken through a pool or a transaction
  pooler it locks nothing, so the runner owns one connection for the whole run.
- A runner waiting inside `pg_advisory_lock` keeps a statement and its snapshot open. `CREATE INDEX
  CONCURRENTLY` in the lock holder's migration waits for every older snapshot, so the two deadlock: the
  waiter is killed with `40P01` and the index build fails on `lock_timeout`. Waiters poll
  `pg_try_advisory_lock` instead.
- A failed `CREATE INDEX CONCURRENTLY` leaves an INVALID index. With `IF NOT EXISTS` a re-run then succeeds
  and keeps the broken index; write the migration without it, and drop the INVALID index the report lists
  before running again.
- Several statements in one simple-protocol call run as one implicit transaction, so DDL plus its ledger row
  is atomic, and a no-transaction migration must be a single statement.
- `CREATE SCHEMA IF NOT EXISTS` is not atomic: concurrent creators fail with `23505` on the catalog's unique
  index (140 of 160 racing calls on Postgres 17). The schema exists; count it as success.
- Interpolated identifiers come from checked names only; values, ledger ids and settings are always bound
  parameters (`set_config` instead of `SET`).
- pg-pool listens for errors only on idle clients. A checked-out client whose backend dies between queries
  emits an unhandled `error` and kills the process unless every client has its own listener, so the guard
  for a pool also listens for the clients it opens.
- A step that throws inside its own transaction leaves the session aborted, where every further statement
  fails with `25P02`: a cleanup in `finally` then replaces the real error, and the unlock fails, leaving the
  session lock held. Roll back first, clean up quietly, and rethrow the first error.
- A shortened name must not have a shape a kept name can take: shorten everything above the length the
  shortened form leaves for the plain part, not only what exceeds the limit.
- `pg.Client.end()` during a connect only half-closes the socket; pg's own connect timer destroys it, so an
  abandoned attempt also sets it.
- Settings for row-level security are transaction-local and set in the transaction's first statement; a
  session-level `SET` leaks to the next borrower of a pooled connection.
- An owner skips row-level security unless the table forces it, and superusers and `BYPASSRLS` roles skip it
  always: the runtime role is checked at boot for all of these, not only one.
- A serializable retry run at once meets the same conflict while the winner is still committing: past its
  serialization check, before its commit is visible. On a server with `fsync` on, two callers on a barrier
  with the winner's flush held by `commit_delay` (PostgreSQL 17.12, the pinned image, 50 runs each):
  immediate retries with `retries: 3` spent the whole budget in 50 of 50 runs at a 30 ms hold; the default
  pause with `retries: 3` succeeded in 50 of 50 at 30 ms but failed 2 of 20 at 60 ms, where the guaranteed
  70 ms of pauses barely outlast the hold; `retries: 4` succeeded in 50 of 50 at 60 and 100 ms. With `fsync`
  off the hold does not happen and every configuration succeeded within three runs.
- pg returns `BIGINT` and `count(*)` as strings and `TIMESTAMPTZ` as `Date`; `pg_locks` is server-wide, so a
  check on it filters by database and key.
- A checksum over the file text breaks on a CRLF checkout; it is taken over LF-normalised text.
- An `import type` of an optional peer is kept in the emitted declarations, so an app without that peer
  fails to typecheck under `skipLibCheck: false`. An entry for optional peers describes what it uses with
  its own interfaces instead.
