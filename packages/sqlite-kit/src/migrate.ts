import type { DatabaseSync } from "node:sqlite";
import { err, ok, type Result } from "@keel-kit/result";
import { InvariantError, isInvariantError } from "@keel-kit/result/invariant";
import { type MigrateFailure, messageOf, SqliteFailures } from "./failures.ts";
import { pragma } from "./pragma.ts";
import { normalizeSql } from "./snapshot.ts";
import { transaction } from "./transaction.ts";

export interface SqliteMigration {
  /** A whole number >= 1; ids ascend through the list. After it runs, `user_version` holds this id. */
  id: number;
  name: string;
  /** SQL run with `exec` (several statements allowed), or a synchronous function given the connection. */
  up: string | ((db: DatabaseSync) => void);
  /**
   * Runs the migration with foreign key enforcement off, for a table rebuild (create the new table, copy,
   * drop the old one, rename). `foreign_keys` cannot change inside a transaction, so a migration cannot
   * switch it off itself, and a DROP TABLE with enforcement on deletes the child rows of ON DELETE CASCADE.
   * With this set, migrate switches enforcement off before the migration's transaction, runs
   * `PRAGMA foreign_key_check` before the version bump (a violation fails the migration and rolls it back)
   * and switches enforcement back on afterwards. On a connection with foreign keys off it changes nothing.
   */
  foreignKeysOff?: boolean;
}

/** The ledger: the id of the last migration applied, 0 for a new database. */
function userVersion(db: DatabaseSync): number {
  const v = pragma(db, "user_version");
  if (typeof v !== "number") throw new InvariantError("PRAGMA user_version returned no number");
  return v;
}

/** A malformed list is a bug in the app's code, not a state of the database. */
function checkList(ms: readonly SqliteMigration[]): void {
  let last = 0;
  for (const m of ms) {
    if (!Number.isInteger(m.id) || m.id < 1 || m.id > 2 ** 31 - 1) {
      throw new InvariantError(
        `migration ${m.name}: id must be a whole number from 1 to 2^31-1, got ${m.id}`,
      );
    }
    if (m.id <= last) {
      throw new InvariantError(`migration ids must ascend: ${m.id} (${m.name}) follows ${last}`);
    }
    last = m.id;
  }
}

/** `PRAGMA foreign_keys = …` or `PRAGMA foreign_keys(…)`, schema-qualified or quoted, in normalized SQL. */
const SETS_FOREIGN_KEYS =
  /\bPRAGMA\s+(?:["`[]?\w+["`\]]?\s*\.\s*)?["`[]?foreign_keys["`\]]?\s*[=(]/i;

/**
 * A SQL migration that sets foreign_keys: SQLite ignores the change inside a transaction, so it would run
 * with enforcement unchanged. That is a bug in the migration; `foreignKeysOff` is the way to run one.
 */
function checkSql(m: SqliteMigration & { up: string }): void {
  if (SETS_FOREIGN_KEYS.test(normalizeSql(m.up))) {
    throw new InvariantError(
      `migration ${m.id} (${m.name}) sets PRAGMA foreign_keys, which SQLite ignores inside the migration's transaction; set foreignKeysOff: true on the migration instead`,
    );
  }
}

function runUp(db: DatabaseSync, m: SqliteMigration): void {
  if (typeof m.up === "string") {
    checkSql({ ...m, up: m.up });
    db.exec(m.up);
    return;
  }
  const returned: unknown = m.up(db);
  if (
    (typeof returned === "object" || typeof returned === "function") &&
    returned !== null &&
    typeof Reflect.get(returned, "then") === "function"
  ) {
    throw new InvariantError(
      `migration ${m.id} (${m.name}) returned a promise; migrations are synchronous`,
    );
  }
}

/**
 * A migration that ran COMMIT or ROLLBACK itself: what it did before is out of reach, so `migration_failed`
 * ("rolled back") would be false. That is a bug in the migration; the version is not bumped.
 */
function endedTransaction(db: DatabaseSync, m: SqliteMigration, cause?: unknown): InvariantError {
  db.exec("PRAGMA temp.user_version = 0");
  return new InvariantError(
    `migration ${m.id} (${m.name}) ended its transaction; part of its work may be committed and its version is not bumped`,
    cause === undefined ? undefined : { cause },
  );
}

/** The rows `PRAGMA foreign_key_check` reports, as `child -> parent` pairs with their count. */
function foreignKeyViolations(db: DatabaseSync): string | undefined {
  const rows = db
    .prepare(
      'SELECT "table" AS child, parent, count(*) AS n FROM pragma_foreign_key_check GROUP BY child, parent ORDER BY child, parent',
    )
    .all();
  if (rows.length === 0) return undefined;
  return rows
    .map((r) => `${String(r["n"])} row(s) of ${String(r["child"])} -> ${String(r["parent"])}`)
    .join(", ");
}

/** Thrown inside a foreignKeysOff migration's transaction to roll it back; never leaves migrate. */
class ForeignKeyViolation extends Error {}

/**
 * Applies the migrations whose id is above the database's `user_version`, in order, each in its own
 * `BEGIN IMMEDIATE` transaction together with its version bump. Returns `{ from, to }`; `from === to` means
 * the database was current.
 *
 * - A database whose version is above the highest id in `ms` is `too_new` and is not touched.
 * - A migration that throws is rolled back with its version bump and returns `migration_failed`; the
 *   migrations before it stay applied, so a later run resumes there.
 * - A migration with `foreignKeysOff` runs with foreign key enforcement off and must leave
 *   `PRAGMA foreign_key_check` clean, or it fails as `migration_failed`; enforcement is restored afterwards.
 * - A connection frozen by a WriteGate (or otherwise query-only) with migrations pending returns `frozen`.
 * - A malformed list (ids not ascending whole numbers from 1), a call inside an open transaction, an `up`
 *   that returns a promise, an `up` that ends its transaction (COMMIT or ROLLBACK) and SQL that sets
 *   `PRAGMA foreign_keys` are bugs and throw an InvariantError; the version is not bumped.
 *
 * Ids only grow: a migration added below the database's version is never run.
 */
export function migrate(
  db: DatabaseSync,
  ms: readonly SqliteMigration[],
): Result<{ from: number; to: number }, MigrateFailure> {
  checkList(ms);
  if (db.isTransaction) throw new InvariantError("migrate runs outside any open transaction");
  const from = userVersion(db);
  const known = ms.at(-1)?.id ?? 0;
  if (from > known) {
    return err(
      SqliteFailures.make("too_new", `database is at version ${from}, beyond the known ${known}`, {
        at: from,
        known,
      }),
    );
  }
  const pending = ms.filter((m) => m.id > from);
  if (pending.length === 0) return ok({ from, to: from });
  if (pragma(db, "query_only") === 1) {
    return err(SqliteFailures.make("frozen", "the database is frozen; migrations wait for thaw"));
  }
  let to = from;
  for (const m of pending) {
    // foreign_keys can only change outside a transaction: switch it off here, restore it in finally.
    const restoreForeignKeys = m.foreignKeysOff === true && pragma(db, "foreign_keys") === 1;
    if (restoreForeignKeys) db.exec("PRAGMA foreign_keys = OFF");
    try {
      transaction(db, () => {
        // Re-read under the write lock: another connection may have applied it since the first read.
        if (userVersion(db) >= m.id) return;
        // A marker in the connection's temp schema, inside the same transaction: if the migration fails
        // with no transaction left, the marker tells a rollback (gone) from a COMMIT the migration ran
        // (kept). The temp schema is private to the connection, so nothing else sees it.
        db.exec(`PRAGMA temp.user_version = ${m.id}`);
        runUp(db, m);
        if (!db.isTransaction) throw endedTransaction(db, m);
        if (restoreForeignKeys) {
          const violations = foreignKeyViolations(db);
          if (violations !== undefined) {
            throw new ForeignKeyViolation(`foreign_key_check found ${violations}`);
          }
        }
        db.exec(`PRAGMA user_version = ${m.id}`);
        db.exec("PRAGMA temp.user_version = 0");
      });
    } catch (error) {
      if (isInvariantError(error)) throw error;
      if (db.isOpen && !db.isTransaction && pragma(db, "temp.user_version") === m.id) {
        throw endedTransaction(db, m, error);
      }
      return err(
        SqliteFailures.make(
          "migration_failed",
          `migration ${m.id} (${m.name}) failed: ${messageOf(error)}`,
          { id: m.id, error: messageOf(error) },
          error,
        ),
      );
    } finally {
      if (restoreForeignKeys && db.isOpen && !db.isTransaction) db.exec("PRAGMA foreign_keys = ON");
    }
    to = m.id;
  }
  return ok({ from, to });
}
