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
| `@keel-kit/sqlite-kit` | node | `node:sqlite`, `@keel-kit/base`, `@keel-kit/log`, `@keel-kit/result`, `zod` |
| `@keel-kit/sqlite-kit/testing/database` | node | `node:sqlite`, `@keel-kit/result`, `zod` |

## API

```ts
import type { DatabaseSync } from "node:sqlite";

interface OpenOptions {
  path: string; busyTimeoutMs: number; synchronous: "NORMAL" | "FULL"; foreignKeys: boolean; readOnly?: boolean;
  clock?: Pick<Clock, "now">;                        // times the wait for the switch to WAL; systemClock() by default
}
const SqliteFailures: Failures<{
  unusable: { path: string; code: string };          // SQLITE_CANTOPEN, SQLITE_NOTADB, SQLITE_READONLY, … or "not_wal"
  busy: { path: string; waitedMs: number };          // a lock held elsewhere outlasted the busy timeout: try again later
  too_new: { at: number; known: number };            // the database's version, the highest id in the list
  migration_failed: { id: number; error: string };
  frozen: {};
}>;
type SqliteFailure = FailureOf<typeof SqliteFailures>;
type OpenFailure = Extract<SqliteFailure, { kind: "unusable" | "busy" }>;
type MigrateFailure = Extract<SqliteFailure, { kind: "too_new" | "migration_failed" | "frozen" }>;
type FrozenFailure = Extract<SqliteFailure, { kind: "frozen" }>;

function openDatabase(o: OpenOptions, logger?: Logger): Result<DatabaseSync, OpenFailure>;
interface SqliteMigration { id: number; name: string; up: string | ((db: DatabaseSync) => void); foreignKeysOff?: boolean }
function migrate(db: DatabaseSync, ms: readonly SqliteMigration[]): Result<{ from: number; to: number }, MigrateFailure>;
type TransactionMode = "immediate" | "deferred";
function transaction<T>(db: DatabaseSync, fn: () => T, mode?: TransactionMode /* "immediate" */): T;
interface WriteGate { readonly frozen: boolean; freeze(): { frozenAt: number }; thaw(): void; check(): Result<void, FrozenFailure> }
function createWriteGate(db: DatabaseSync, clock: Pick<Clock, "now">): WriteGate;
function catalogSnapshot(db: DatabaseSync): string;
type SqliteCode = "SQLITE_OK" | "SQLITE_ERROR" | "SQLITE_BUSY" | "SQLITE_CONSTRAINT" | "SQLITE_READONLY" | …;  // the 29 primary codes
function sqliteCodeOf(error: unknown): SqliteCode | undefined;   // the primary code of an error node:sqlite threw

// @keel-kit/sqlite-kit/testing/database
function memoryDatabase(ms: readonly SqliteMigration[]): DatabaseSync;
```

```ts
const opened = openDatabase({ path: join(dataDir, "app.db"), busyTimeoutMs: 5_000, synchronous: "NORMAL", foreignKeys: true }, logger);
if (!opened.ok) return opened;                       // unusable, or busy: another process holds a lock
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

- Sets `busy_timeout` first, then `journal_mode=WAL` (always), `synchronous` and `foreign_keys`. `NORMAL` is
  durable across an app crash in WAL mode; `FULL` also across a power loss, at the cost of an fsync per commit.
- The switch to WAL waits up to `busyTimeoutMs` for a lock another connection holds, a read lock or a write
  lock. SQLite's busy handler covers only the read lock there, so `openDatabase` waits for a write lock itself:
  it waits under the busy timeout with `BEGIN IMMEDIATE` (rolled back at once), tries the switch again, and
  stops once `busyTimeoutMs` has passed on `clock`. It logs `sqlite.open_waiting` when it starts waiting. A lock
  still held then is `busy`, with `waitedMs`: a short-lived state, so open again later (several processes
  opening a new database at once meet it). The wait runs well past `busyTimeoutMs`, because SQLite's busy
  handler adds up the sleeps it asks for rather than the time that passes, and each sleep and retry takes
  longer than asked. Measured on one machine (macOS, Node 26), for the open and for a bare `BEGIN IMMEDIATE`
  alike: about 2x the timeout at 5 s (5 000 → 10 500 to 11 100 ms), 2.5x to 3x at 1 s (1 000 → 2 400 to
  2 900 ms), 3.5x at 500 ms and 5x to 8x below 100 ms (50 → 260 to 410 ms). A busy timeout of 0 does not
  wait. Choose `busyTimeoutMs` from the longest wait the app can accept divided by that factor; it is not a
  deadline.
- A file that cannot be opened (a missing directory), is not a database, or cannot run WAL is `unusable`.
  `code` is SQLite's primary result code name; a read-only open of a database that is not already in WAL
  mode gives `SQLITE_READONLY`, because switching the journal is a write. `not_wal` covers a journal that
  stays out of WAL without an error. `unusable` does not change by trying again: the file, its folder or the
  options must change. The connection is closed before any failure returns, and the failure is logged as
  `sqlite.open_failed`; a successful open logs `sqlite.opened`.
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
  `journal_mode`) cannot be migrations. SQLite ignores `PRAGMA foreign_keys` inside a transaction; see
  [What is caught](#what-is-caught) for how `migrate` refuses a migration that relies on it. A migration that ends its own transaction with `COMMIT` or `ROLLBACK`
  is a bug and throws an `InvariantError`, also when it fails afterwards: what it did before is out of reach of
  a rollback, so `migration_failed` would be false. The version is not bumped.

#### Rebuilding a table

SQLite changes some things about a table (a column's type or constraint, a foreign key) only by rebuilding it:
create the new table, copy the rows, drop the old table, rename the new one. With foreign keys on, the
`DROP TABLE` deletes the child rows of every `ON DELETE CASCADE` reference to it. Mark such a migration
`foreignKeysOff: true`:

```ts
const rebuildNotes: SqliteMigration = {
  id: 3,
  name: "notes body not null",
  foreignKeysOff: true,
  up: `CREATE TABLE notes_new (id INTEGER PRIMARY KEY, body TEXT NOT NULL DEFAULT '');
       INSERT INTO notes_new SELECT id, coalesce(body, '') FROM notes;
       DROP TABLE notes;
       ALTER TABLE notes_new RENAME TO notes;`,
};
```

On a connection with foreign keys on, `migrate` switches them off before that migration's transaction,
runs `PRAGMA foreign_key_check` after the migration and before its version bump, and switches them back on
afterwards, also when the migration fails. A row left without its parent fails the migration as
`migration_failed` (the error names the child and parent tables) and rolls it back. References to the old
table name resolve to the renamed table. Indexes and triggers on the old table are dropped with it, and a
view that reads it makes the rename fail (`error in view …`, rolled back as `migration_failed`): drop those
views before the copy, and create the indexes, triggers and views again in the same migration. On a
connection with foreign keys off the flag changes nothing.

#### What is caught

A migration cannot switch foreign keys off itself: `PRAGMA foreign_keys` inside its transaction is ignored
and reads back unchanged. `migrate` checks two things, and both throw an `InvariantError` pointing at
`foreignKeysOff: true`, with the migration rolled back and its version not bumped:

- **What the migration did, for SQL and functions alike.** Before a migration that runs with foreign keys
  enforced (no `foreignKeysOff`, on a connection with them on), `migrate` marks both tables of every
  reference in the main schema declared `ON DELETE CASCADE`, `SET NULL` or `SET DEFAULT`, with a temp
  trigger that never fires. SQLite drops a table's triggers with the table and keeps them through a rename,
  so afterwards `migrate` knows which of those tables were dropped, under any name. A parent table dropped
  while its child table is still there is refused: the drop's implicit `DELETE` has run the reference's
  action on the child's rows. This catches a rebuild in a function `up` that first runs the ignored pragma,
  and a rebuild that renames the old table away and drops it later. It reads only the schema, never the
  rows, so it costs the same on a large database and catches the bug on an empty test database too. The
  markers live in the connection's temp schema and are gone when `migrate` returns.
- **The text of SQL migrations.** SQL that sets `PRAGMA foreign_keys` (`= …` or `(…)`, also quoted or
  schema-qualified) is refused before it runs. Comments and string literals are not read, so a value that
  mentions the pragma passes.

Not caught, by design or because nothing observable is left:

- a `DELETE` of parent rows the migration runs itself: its cascade is the declared behaviour and runs, also in
  a function `up` that ran the ignored pragma first (SQL that does so is refused by the text check);
- a drop of a parent table whose child table is dropped in the same migration (drop the child first, or copy
  its rows before the parent goes);
- references declared `NO ACTION` or `RESTRICT` (the default): dropping a parent that still has child rows
  fails with SQLite's `FOREIGN KEY constraint failed`, as `migration_failed`;
- references created inside the migration, and tables outside the main schema.

### transaction

The outermost call opens `BEGIN IMMEDIATE` by default: the write lock is taken at BEGIN, where the busy
timeout waits for it, instead of at the first write of a read-then-write, where SQLite returns SQLITE_BUSY
without waiting. `deferred` takes the lock at the first write. On a query-only connection (a frozen gate) the
outermost call opens `BEGIN DEFERRED` whatever the mode, because `BEGIN IMMEDIATE` is itself a write there:
reads go through, and SQLite still rejects the first write with SQLITE_READONLY. A call inside an open
transaction runs in a savepoint, so an inner failure rolls back only the inner work. When `fn` throws, the work is rolled back and
the error reaches the caller unchanged, as do errors the database throws on BEGIN or COMMIT (SQLITE_BUSY after
the busy timeout). The wait at BEGIN for a lock held elsewhere is SQLite's own and runs past the busy timeout by
the factor measured under openDatabase: about 2x at 5 s, more for shorter timeouts. `fn` is synchronous; a returned promise is a bug. `fn` must not end the transaction it runs in:
returning with the transaction closed by its own `COMMIT` or `ROLLBACK` is a bug and throws an
`InvariantError`.

### Errors

Every expected failure of `openDatabase`, `migrate` and `WriteGate.check` is a Result, and each return type
names only the kinds that call can return. `transaction` returns what `fn` returns and passes on what `fn` or
the database throws: the callback is the caller's code, and its errors are the caller's to type. Errors from
node:sqlite are `Error`s with `code` `"ERR_SQLITE_ERROR"`, the extended result code as `errcode` and SQLite's
text as `errstr`; `sqliteCodeOf(error)` gives the primary code name (`"SQLITE_BUSY"` once the busy timeout has
run out at BEGIN or COMMIT, `"SQLITE_CONSTRAINT"`, `"SQLITE_READONLY"` for a write on a frozen connection).
It reads only such an error: anything else, including a plain object or an app's own error that carries an
`errcode`, gives `undefined`. The `frozen` message names the time of the freeze in ISO 8601.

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
written, and so is the case of keywords, type names and identifiers: SQLite stores each CREATE statement as
it was written, so `as select` and `AS SELECT` give different snapshots. Write schema SQL in one style. SQLite's internal objects (`sqlite_*`, automatic indexes) and the shadow tables of virtual tables
are left out. The text ends with a newline.

## Seams

sqlite-kit owns no seam. It takes:

- the database path, on a volume the app provides;
- `Clock` from `@keel-kit/base` (only `now`), for `frozenAt` and for timing the open's wait for the switch to
  WAL (`OpenOptions.clock`, `systemClock()` when left out); tests pass `fakeClock` from
  `@keel-kit/base/testing/clock` or a scripted `now`;
- `logger?: Logger` from `@keel-kit/log`, defaulting to the no-op logger.

`./testing/database` holds `memoryDatabase(ms)`: a fresh `:memory:` connection with foreign keys on and `ms`
applied by the same `migrate`, for the tests of stores built on SQLite. A failing migration there is a bug in
the test's list and throws an `InvariantError` carrying the failure. An in-memory database has no WAL and no
second connection, so tests of locking and durability open a file with `openDatabase`.

## Testing

- `test/sqlite.contract.test.ts` is the conformance kit. Each rule runs against a file opened by
  `openDatabase` and against `memoryDatabase`: migrating from 0 and from a middle version, a current database,
  a `too_new` database left untouched, a failed SQL or function migration rolled back with its version bump, a
  table rebuild with `foreignKeysOff` that keeps its child rows and their enforcement, a
  frozen gate rejecting writes (also a write that skipped `check()`) while reads continue, bare and through
  `transaction` with a nested call, and thaw restoring them, and a snapshot that is equal across creation order, formatting and comments and differs after a
  change. On a file only: WAL after open, the snapshot across a reopen, a `too_new` file unchanged byte for
  byte, and busy_timeout. For busy_timeout the test holds the write lock and a worker thread writes through
  `openDatabase`: with a busy timeout of 0 the write fails with SQLITE_BUSY, and with one it lands once the
  lock is released. A second worker opens a database still in rollback-journal mode while the test holds its
  write lock, and the test releases the lock only once the open reports that it is waiting: the open must
  wait for the lock and end in WAL. The workers load the package source with `--conditions=keel-source`.
- `test/open.test.ts`: the pragmas set on open, each `unusable` case and its log line, a read-only open,
  `busy` under a held write lock (at a busy timeout of 0, and after a wait and a second attempt once a
  scripted clock reaches the timeout), the narrowed failure types, and bad options as bugs.
- `test/migrate.test.ts`: gaps in ids, `frozen` with migrations pending, malformed lists, a call inside a
  transaction, an async `up` and an `up` that commits (also one that commits and then fails) as bugs with the
  version unbumped, `migration_failed` for a migration SQLite rolled back by itself, `foreignKeysOff` (an
  unflagged rebuild refused with its child rows kept, also from a function `up` that runs the ignored pragma
  and from a rebuild that renames the parent away first; a cascade from the migration's own `DELETE`, a
  rename, a drop of child and parent and the pragma's text in a string literal let through, with no marker
  left behind, also after a migration that commits; SQL that sets `foreign_keys` as a bug, a rebuild that
  orphans rows as `migration_failed` with enforcement restored, a connection with foreign keys off left so),
  and the gate's idempotent freeze, its message and single owner.
- `test/transaction.test.ts`: a database error passed through and read with `sqliteCodeOf` (and look-alike
  objects and errors not read), commit and value, rollback with the same error, savepoints, a returned promise
  and a callback that ends its transaction as bugs, a deferred BEGIN on a query-only connection, and the lock taken at BEGIN IMMEDIATE but not at BEGIN DEFERRED.
- `test/snapshot.test.ts`: the exact text for a schema with every object type, comment and whitespace
  normalization, case kept as written, and top-level splitting of a table's definitions.

## Lessons

- WAL is set on every open and checked: the journal mode is a property of the file, and a connection that
  silently stays in rollback mode blocks readers during every write.
- Set the busy timeout before anything else on a connection, or the first statement can fail with
  SQLITE_BUSY while another connection holds a lock.
- The switch to WAL takes a read lock and then needs the write lock; SQLite does not wait for a write lock
  held elsewhere there, because waiting while holding a read lock could deadlock. The open waits for that
  lock with a statement the busy handler covers, then tries again, within the busy timeout. A lock that
  outlasts it is a short-lived `busy`, never `unusable`, so the app opens again instead of giving up.
- `foreign_keys` cannot change inside a transaction, and a migration runs in one. A table rebuild with
  foreign keys on deletes the child rows of cascading references at DROP TABLE, silently. Rebuilds switch
  enforcement off outside the transaction, check `foreign_key_check` before the version bump, and switch it
  back on.
- A function cannot be scanned for the pragma it runs, and after the fact a cascade leaves a consistent
  database with fewer rows. What does leave a trace is the drop: a temp trigger on each table of a cascading
  reference is dropped with its table and follows a rename, so a missing one names the dropped parent,
  from the schema alone.
- SQLite's busy timeout is a count of planned sleeps, not a deadline: a wait runs about twice as long at 5 s
  and several times as long below 100 ms.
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
- A schema snapshot sorted by object and stripped of comments and whitespace does not depend on creation
  order or layout, so a drift report shows a real change; the case of the SQL is kept as written.
- node:sqlite reports errors with the extended result code in `errcode`; the primary code is its low byte.
