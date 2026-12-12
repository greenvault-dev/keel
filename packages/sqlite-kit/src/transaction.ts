import type { DatabaseSync } from "node:sqlite";
import { InvariantError } from "@keel-kit/result/invariant";
import { pragma } from "./pragma.ts";

export const TRANSACTION_MODES = ["immediate", "deferred"] as const;
export type TransactionMode = (typeof TRANSACTION_MODES)[number];

/** Savepoints opened per connection, so each nested level gets its own name. */
const depth = new WeakMap<DatabaseSync, number>();

function isThenable(value: unknown): boolean {
  return (
    (typeof value === "object" || typeof value === "function") &&
    value !== null &&
    typeof Reflect.get(value, "then") === "function"
  );
}

function endedBug(): InvariantError {
  return new InvariantError("the callback ended the transaction it runs in");
}

function asyncBug(): InvariantError {
  return new InvariantError(
    "transaction callbacks are synchronous: a promise would let the transaction close before its work",
  );
}

/**
 * Runs `fn` inside a transaction and returns its value. The outermost call opens `BEGIN IMMEDIATE` by default,
 * which takes the write lock up front, so a writer waits for the lock at BEGIN (under busy_timeout) instead of
 * failing on its first write with SQLITE_BUSY; `deferred` takes it on the first write. A call inside an open
 * transaction runs in a savepoint, and `mode` does not apply to it.
 *
 * On a query-only connection (a frozen WriteGate) the outermost call opens `BEGIN DEFERRED` whatever the mode:
 * BEGIN IMMEDIATE is itself a write there and would fail, while a deferred transaction lets reads through and
 * SQLite still rejects the first write with SQLITE_READONLY.
 *
 * If `fn` throws, the transaction (or the savepoint) is rolled back and the error reaches the caller
 * unchanged; so does an error the database throws on BEGIN or COMMIT, such as SQLITE_BUSY once
 * busy_timeout has run out; SQLite's wait at BEGIN runs past busy_timeout (measured about 2x at 5 s, more
 * for shorter timeouts). `fn` is synchronous: a returned promise is a bug, rolled back and thrown as an
 * InvariantError. `fn` must not end the transaction it runs in with COMMIT or ROLLBACK: when it returns with
 * the transaction closed, that is a bug and throws an InvariantError, because what it did before closing is
 * already committed or undone and is out of the helper's reach.
 */
export function transaction<T>(db: DatabaseSync, fn: () => T, mode?: TransactionMode): T {
  const m = mode ?? "immediate";
  if (m !== "immediate" && m !== "deferred") {
    throw new InvariantError(`unknown transaction mode ${String(m)}`);
  }
  if (db.isTransaction) return inSavepoint(db, fn);
  // Under query_only, BEGIN IMMEDIATE fails as a write; there is no write lock worth taking anyway.
  const immediate = m === "immediate" && pragma(db, "query_only") !== 1;
  db.exec(immediate ? "BEGIN IMMEDIATE" : "BEGIN DEFERRED");
  let value: T;
  try {
    value = fn();
    if (isThenable(value)) throw asyncBug();
    if (!db.isTransaction) throw endedBug();
    db.exec("COMMIT");
  } catch (error) {
    // SQLite rolls some errors back by itself (SQLITE_FULL, ON CONFLICT ROLLBACK); then there is nothing left.
    if (db.isOpen && db.isTransaction) db.exec("ROLLBACK");
    throw error;
  }
  return value;
}

function inSavepoint<T>(db: DatabaseSync, fn: () => T): T {
  const level = (depth.get(db) ?? 0) + 1;
  const name = `keel_sp_${level}`;
  db.exec(`SAVEPOINT ${name}`);
  depth.set(db, level);
  try {
    const value = fn();
    if (isThenable(value)) throw asyncBug();
    if (!db.isTransaction) throw endedBug();
    db.exec(`RELEASE ${name}`);
    return value;
  } catch (error) {
    if (db.isOpen && db.isTransaction) {
      db.exec(`ROLLBACK TO ${name}`);
      db.exec(`RELEASE ${name}`);
    }
    throw error;
  } finally {
    depth.set(db, level - 1);
  }
}
