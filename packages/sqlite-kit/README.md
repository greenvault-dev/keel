# @keel-kit/sqlite-kit

## Purpose

node:sqlite for single-process apps. It opens a database file with WAL and safety pragmas, applies
migrations ledgered in SQLite's `user_version`, runs synchronous work in an immediate-mode transaction,
freezes writes while reads continue, and writes a text snapshot of the schema for a snapshot gate. It uses the
`node:sqlite` module built into Node and no third-party driver. Store adapters that keep their data in SQLite
open and migrate through it.

## Install

```sh
pnpm add @keel-kit/sqlite-kit @keel-kit/base @keel-kit/log @keel-kit/result zod
```

`@keel-kit/base`, `@keel-kit/log`, `@keel-kit/result` and `zod` are peers. Pin exact versions in
applications; inside keel they are caret peers. Available once keel's packages are published. Node 22.18 or
newer: the lowest version on which its suite passes without flags (Node 22 prints an experimental warning on
first use of `node:sqlite`).

| Entry | Platform | Imports |
|---|---|---|
| `@keel-kit/sqlite-kit` | node | `node:sqlite`, `@keel-kit/base` (types), `@keel-kit/log`, `@keel-kit/result`, `zod` |
| `@keel-kit/sqlite-kit/testing/database` | node | `node:sqlite`, `@keel-kit/result`, `zod` |

## API

```ts
import type { DatabaseSync } from "node:sqlite";

interface OpenOptions { path: string; busyTimeoutMs: number; synchronous: "NORMAL" | "FULL"; foreignKeys: boolean; readOnly?: boolean }
const SqliteFailures: Failures<{
  unusable: { path: string; code: string };          // SQLITE_CANTOPEN, SQLITE_NOTADB, SQLITE_READONLY, … or "not_wal"
  too_new: { at: number; known: number };            // the database's version, the highest id in the list
  migration_failed: { id: number; error: string };
  frozen: {};
}>;
type SqliteFailure = FailureOf<typeof SqliteFailures>;

function openDatabase(o: OpenOptions, logger?: Logger): Result<DatabaseSync, SqliteFailure>;
interface SqliteMigration { id: number; name: string; up: string | ((db: DatabaseSync) => void) }
function migrate(db: DatabaseSync, ms: readonly SqliteMigration[]): Result<{ from: number; to: number }, SqliteFailure>;
type TransactionMode = "immediate" | "deferred";
function transaction<T>(db: DatabaseSync, fn: () => T, mode?: TransactionMode /* "immediate" */): T;
interface WriteGate { readonly frozen: boolean; freeze(): { frozenAt: number }; thaw(): void; check(): Result<void, SqliteFailure> }
function createWriteGate(db: DatabaseSync, clock: Pick<Clock, "now">): WriteGate;
function catalogSnapshot(db: DatabaseSync): string;

// @keel-kit/sqlite-kit/testing/database
function memoryDatabase(ms: readonly SqliteMigration[]): DatabaseSync;
```

```ts
const opened = openDatabase({ path: join(dataDir, "app.db"), busyTimeoutMs: 5_000, synchronous: "NORMAL", foreignKeys: true }, logger);
if (!opened.ok) return opened;                       // unusable
const db = opened.value;
const migrated = migrate(db, [...accountMigrations, ...logMigrations]);
if (!migrated.ok) return migrated;                   // too_new, migration_failed or frozen

const gate = createWriteGate(db, systemClock());
function addNote(body: string): Result<void, SqliteFailure> {
  const open = gate.check();
  if (!open.ok) return open;                          // frozen
  transaction(db, () => db.prepare("INSERT INTO notes (body) VALUES (?)").run(body));
  return ok();
}
```

### openDatabase

- Sets `busy_timeout` first, so the switch to WAL waits out a lock held elsewhere, then `journal_mode=WAL`
  (always), `synchronous` and `foreign_keys`. `NORMAL` is durable across an app crash in WAL mode; `FULL`
  also across a power loss, at the cost of an fsync per commit.
- A file that cannot be opened (a missing directory), is not a database, or cannot run WAL is `unusable`.
  `code` is SQLite's primary result code name; a read-only open of a database that is not already in WAL
  mode gives `SQLITE_READONLY`, because switching the journal is a write. `not_wal` covers a journal that
  stays out of WAL without an error. The connection is closed before the failure returns, and the failure is
  logged as `sqlite.open_failed`; a successful open logs `sqlite.opened`.
- The directory of `path` must exist: the volume belongs to the app. `:memory:`, an empty path, a busy timeout
  that is not a whole number from 0 to 2^31 - 1 and an unknown `synchronous` are bugs and throw an
  `InvariantError`.

### migrate

- `user_version` is the ledger: it holds the id of the last migration applied, 0 for a new database. Ids are
  whole numbers from 1, ascending through the list; gaps are allowed, so lists from several packages can be
  joined with ids the app assigns. A list that breaks this is a bug and throws.
- Each pending migration (id above the version) runs in its own `BEGIN IMMEDIATE` transaction together with
  its version bump. A string runs through `exec`, several statements allowed; a function gets the connection
  and must be synchronous (a returned promise is a bug: rolled back, thrown). The version is read again under
  the write lock before each one.
- A migration that throws is rolled back with its version bump and returns `migration_failed` with its id and
  the error message; the migrations before it stay applied, so the next run resumes at the failed one.
- A database above the highest id is `too_new` and is never touched. Ids only grow: a migration added below
  the version a database already has never runs there.
- With migrations pending on a frozen connection, `migrate` returns `frozen`. Calling it inside an open
  transaction is a bug and throws. Statements SQLite refuses inside a transaction (`VACUUM`, a change of
  `journal_mode`) cannot be migrations. A migration that ends its own transaction with `COMMIT` or `ROLLBACK`
  is a bug and throws an `InvariantError`, also when it fails afterwards: what it did before is out of reach of
  a rollback, so `migration_failed` would be false. The version is not bumped.

### transaction

The outermost call opens `BEGIN IMMEDIATE` by default: the write lock is taken at BEGIN, where the busy
timeout waits for it, instead of at the first write of a read-then-write, where SQLite returns SQLITE_BUSY
without waiting. `deferred` takes the lock at the first write. On a query-only connection (a frozen gate) the
outermost call opens `BEGIN DEFERRED` whatever the mode, because `BEGIN IMMEDIATE` is itself a write there:
reads go through, and SQLite still rejects the first write with SQLITE_READONLY. A call inside an open
transaction runs in a savepoint, so an inner failure rolls back only the inner work. When `fn` throws, the work is rolled back and
the error reaches the caller unchanged, as do errors the database throws on BEGIN or COMMIT (SQLITE_BUSY after
the busy timeout). `fn` is synchronous; a returned promise is a bug. `fn` must not end the transaction it runs in:
returning with the transaction closed by its own `COMMIT` or `ROLLBACK` is a bug and throws an
`InvariantError`.

### WriteGate

`freeze()` sets `PRAGMA query_only` on the connection, so SQLite rejects every write with SQLITE_READONLY,
including a write that never asked the gate: a write is rejected, never lost. Reads continue, bare or
inside `transaction` in its default mode. `check()`
returns `frozen` so a writer can refuse before it starts. `freeze()` is idempotent and returns the time of the
first call; `thaw()` lifts the freeze and is a no-op when not frozen. A transaction already open when the gate
freezes may still commit what it wrote. The gate owns `query_only` on its connection, so a second gate for the
same connection throws.

### catalogSnapshot

A text form of the main schema, meant as the `actual` of guards' `compareSnapshot`:

```text
user_version 4
table notes STRICT
  id INTEGER PRIMARY KEY AUTOINCREMENT
  body TEXT NOT NULL UNIQUE
index notes_by_body on notes
  CREATE INDEX notes_by_body ON notes (body)
```

`user_version` comes first, then tables, indexes, views and triggers, each group sorted by name, so the text
depends on the schema and not on the order objects were created in. A table lists one column or constraint
per line, so a diff points at what changed; a virtual table, index, view or trigger shows its CREATE
statement. Comments and runs of whitespace in the stored SQL are normalized away; quoted text is kept as
written. SQLite's internal objects (`sqlite_*`, automatic indexes) and the shadow tables of virtual tables
are left out. The text ends with a newline.

## Seams

sqlite-kit owns no seam. It takes:

- the database path, on a volume the app provides;
- `Clock` from `@keel-kit/base` (only `now`), for `frozenAt`; tests pass `fakeClock` from
  `@keel-kit/base/testing/clock`;
- `logger?: Logger` from `@keel-kit/log`, defaulting to the no-op logger.

`./testing/database` holds `memoryDatabase(ms)`: a fresh `:memory:` connection with foreign keys on and `ms`
applied by the same `migrate`, for the tests of stores built on SQLite. A failing migration there is a bug in
the test's list and throws an `InvariantError` carrying the failure. An in-memory database has no WAL and no
second connection, so tests of locking and durability open a file with `openDatabase`.

## Testing

- `test/sqlite.contract.test.ts` is the conformance kit. Each rule runs against a file opened by
  `openDatabase` and against `memoryDatabase`: migrating from 0 and from a middle version, a current database,
  a `too_new` database left untouched, a failed SQL or function migration rolled back with its version bump, a
  frozen gate rejecting writes (also a write that skipped `check()`) while reads continue, bare and through
  `transaction` with a nested call, and thaw restoring them, and a snapshot that is equal across creation order, formatting and comments and differs after a
  change. On a file only: WAL after open, the snapshot across a reopen, a `too_new` file unchanged byte for
  byte, and busy_timeout. For busy_timeout the test holds the write lock and a worker thread writes through
  `openDatabase`: with a busy timeout of 0 the write fails with SQLITE_BUSY, and with one it lands once the
  lock is released. The worker loads the package source with `--conditions=keel-source`.
- `test/open.test.ts`: the pragmas set on open, each `unusable` case and its log line, a read-only open, and
  bad options as bugs.
- `test/migrate.test.ts`: gaps in ids, `frozen` with migrations pending, malformed lists, a call inside a
  transaction, an async `up` and an `up` that commits (also one that commits and then fails) as bugs with the
  version unbumped, `migration_failed` for a migration SQLite rolled back by itself, and the gate's idempotent freeze and single owner.
- `test/transaction.test.ts`: commit and value, rollback with the same error, savepoints, a returned promise
  and a callback that ends its transaction as bugs, a deferred BEGIN on a query-only connection, and the lock taken at BEGIN IMMEDIATE but not at BEGIN DEFERRED.
- `test/snapshot.test.ts`: the exact text for a schema with every object type, comment and whitespace
  normalization, and top-level splitting of a table's definitions.

## Lessons

- WAL is set on every open and checked: the journal mode is a property of the file, and a connection that
  silently stays in rollback mode blocks readers during every write.
- Set the busy timeout before anything else on a connection, including the switch to WAL, or the first
  statement can fail with SQLITE_BUSY while another connection holds a lock.
- A deferred transaction that reads and then writes cannot wait for the write lock: SQLite returns
  SQLITE_BUSY at once, because waiting could deadlock. Writers start with BEGIN IMMEDIATE, so the wait happens
  at BEGIN, under the busy timeout.
- A migration and its version bump commit together, or a crash between them runs the migration twice. A
  database newer than the code is left alone; migrating it backwards or around it loses data.
- Under `query_only`, `BEGIN IMMEDIATE` is a write and fails: a transaction helper that defaults to immediate
  must fall back to deferred there, or a freeze stops reads that run inside a transaction.
- A migration that runs `COMMIT` itself commits its partial work, and a version bump after it lands in
  autocommit. Check that the transaction is still open before the bump, and tell a rollback SQLite did by
  itself (RAISE(ROLLBACK), a full disk) from a commit the migration did with a marker in the connection's temp
  schema, which is rolled back with the transaction.
- `user_version` is a ledger only of the latest id: it cannot notice a migration added below it. Ids only
  grow.
- A write freeze enforced by the database (`query_only`) cannot be bypassed by a writer that forgets to ask;
  the gate's `check()` only lets a writer refuse early with a typed failure.
- A schema snapshot sorted by object and stripped of comments and whitespace depends only on the schema, so a
  drift report shows a real change.
- node:sqlite reports errors with the extended result code in `errcode`; the primary code is its low byte.
