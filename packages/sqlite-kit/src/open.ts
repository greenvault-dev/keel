import { DatabaseSync } from "node:sqlite";
import { type Logger, noopLogger } from "@keel-kit/log";
import { err, ok, type Result } from "@keel-kit/result";
import { InvariantError } from "@keel-kit/result/invariant";
import { type SqliteFailure, SqliteFailures, sqliteCodeOf } from "./failures.ts";
import { pragma } from "./pragma.ts";

export interface OpenOptions {
  /** The database file, on a volume the app owns. Its directory must exist. */
  path: string;
  /** How long a statement waits for a lock held by another connection before SQLITE_BUSY; whole ms, >= 0. */
  busyTimeoutMs: number;
  /** NORMAL is durable across an app crash in WAL mode; FULL also across a power loss. */
  synchronous: "NORMAL" | "FULL";
  foreignKeys: boolean;
  /** Opens without write access. The database must already exist and be in WAL mode. */
  readOnly?: boolean;
}

const MAX_BUSY_TIMEOUT_MS = 2 ** 31 - 1;

function checkOptions(o: OpenOptions): void {
  if (o.path === "" || o.path === ":memory:") {
    throw new InvariantError("openDatabase needs a file path; tests use memoryDatabase");
  }
  if (o.synchronous !== "NORMAL" && o.synchronous !== "FULL") {
    throw new InvariantError(`synchronous must be NORMAL or FULL, got ${String(o.synchronous)}`);
  }
  if (
    !Number.isInteger(o.busyTimeoutMs) ||
    o.busyTimeoutMs < 0 ||
    o.busyTimeoutMs > MAX_BUSY_TIMEOUT_MS
  ) {
    throw new InvariantError(
      `busyTimeoutMs must be a whole number from 0 to ${MAX_BUSY_TIMEOUT_MS}, got ${o.busyTimeoutMs}`,
    );
  }
}

/**
 * Opens the database at `o.path` and sets it up: busy_timeout first (so the switch to WAL waits out a lock),
 * then journal_mode=WAL always, synchronous and foreign_keys. A file that cannot be opened, is not a
 * database, or stays out of WAL (a read-only open of a database in another journal mode) is `unusable`, and
 * the connection is closed again. An empty path or `:memory:` is a bug: they cannot run WAL.
 */
export function openDatabase(o: OpenOptions, logger?: Logger): Result<DatabaseSync, SqliteFailure> {
  checkOptions(o);
  const log = logger ?? noopLogger;
  const readOnly = o.readOnly ?? false;
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(o.path, { readOnly });
    // Integers are checked above, and the other values come from closed sets: nothing user-supplied is
    // spliced into the statements.
    db.exec(`PRAGMA busy_timeout = ${o.busyTimeoutMs}`);
    const mode = pragma(db, "journal_mode = WAL");
    if (mode !== "wal") {
      db.close();
      log.warn("sqlite.open_failed", { path: o.path, code: "not_wal", journalMode: mode });
      return err(
        SqliteFailures.make(
          "unusable",
          `${o.path} cannot run in WAL mode (journal_mode ${String(mode)})`,
          {
            path: o.path,
            code: "not_wal",
          },
        ),
      );
    }
    db.exec(`PRAGMA synchronous = ${o.synchronous}`);
    db.exec(`PRAGMA foreign_keys = ${o.foreignKeys ? "ON" : "OFF"}`);
  } catch (error) {
    if (db?.isOpen === true) db.close();
    const code = sqliteCodeOf(error);
    if (code === undefined)
      throw new InvariantError(`unexpected error opening ${o.path}`, { cause: error });
    log.warn("sqlite.open_failed", { path: o.path, code, err: error });
    return err(
      SqliteFailures.make(
        "unusable",
        `cannot open ${o.path}: ${code}`,
        { path: o.path, code },
        error,
      ),
    );
  }
  log.info("sqlite.opened", { path: o.path, readOnly, synchronous: o.synchronous });
  return ok(db);
}
