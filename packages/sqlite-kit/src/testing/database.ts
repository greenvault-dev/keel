// An in-memory database for the tests of packages that store in SQLite: migrated, with foreign keys on.
import { DatabaseSync } from "node:sqlite";
import { InvariantError } from "@keel-kit/result/invariant";
import { migrate, type SqliteMigration } from "../migrate.ts";

/**
 * A fresh `:memory:` connection with foreign keys on and `ms` applied, for store tests. Each call is its own
 * database. It runs the same `migrate` as production, so a migration that fails here fails there; a failure
 * is a bug in the test's migrations and throws an InvariantError carrying the failure. An in-memory
 * database has no WAL and no second connection: tests of locking and durability open a file with
 * openDatabase.
 */
export function memoryDatabase(ms: readonly SqliteMigration[]): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON");
  const migrated = migrate(db, ms);
  if (!migrated.ok) {
    db.close();
    throw new InvariantError(`memoryDatabase: ${migrated.error.message}`, {
      cause: migrated.error,
    });
  }
  return db;
}
