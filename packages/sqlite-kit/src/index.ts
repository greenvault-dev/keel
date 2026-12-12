// node:sqlite for single-process apps: WAL and safety pragmas on open, migrations ledgered in user_version,
// an immediate-mode transaction helper, a write gate and a catalog snapshot.
export {
  type FrozenFailure,
  type MigrateFailure,
  type OpenFailure,
  type SqliteCode,
  type SqliteFailure,
  SqliteFailures,
  sqliteCodeOf,
} from "./failures.ts";
export { createWriteGate, type WriteGate } from "./gate.ts";
export { migrate, type SqliteMigration } from "./migrate.ts";
export { type OpenOptions, openDatabase } from "./open.ts";
export { catalogSnapshot } from "./snapshot.ts";
export { type TransactionMode, transaction } from "./transaction.ts";
