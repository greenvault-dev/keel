import type { DatabaseSync } from "node:sqlite";
import { err, ok, type Result } from "@keel-kit/result";
import { InvariantError, isInvariantError } from "@keel-kit/result/invariant";
import { messageOf, type SqliteFailure, SqliteFailures } from "./failures.ts";
import { pragma } from "./pragma.ts";
import { transaction } from "./transaction.ts";

export interface SqliteMigration {
  /** A whole number >= 1; ids ascend through the list. After it runs, `user_version` holds this id. */
  id: number;
  name: string;
  /** SQL run with `exec` (several statements allowed), or a synchronous function given the connection. */
  up: string | ((db: DatabaseSync) => void);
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

function runUp(db: DatabaseSync, m: SqliteMigration): void {
  if (typeof m.up === "string") {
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

/**
 * Applies the migrations whose id is above the database's `user_version`, in order, each in its own
 * `BEGIN IMMEDIATE` transaction together with its version bump. Returns `{ from, to }`; `from === to` means
 * the database was current.
 *
 * - A database whose version is above the highest id in `ms` is `too_new` and is not touched.
 * - A migration that throws is rolled back with its version bump and returns `migration_failed`; the
 *   migrations before it stay applied, so a later run resumes there.
 * - A connection frozen by a WriteGate (or otherwise query-only) with migrations pending returns `frozen`.
 * - A malformed list (ids not ascending whole numbers from 1), a call inside an open transaction, an `up`
 *   that returns a promise and an `up` that ends its transaction (COMMIT or ROLLBACK) are bugs and throw an
 *   InvariantError; the version is not bumped.
 *
 * Ids only grow: a migration added below the database's version is never run.
 */
export function migrate(
  db: DatabaseSync,
  ms: readonly SqliteMigration[],
): Result<{ from: number; to: number }, SqliteFailure> {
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
    }
    to = m.id;
  }
  return ok({ from, to });
}
