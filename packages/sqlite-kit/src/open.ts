import { DatabaseSync } from "node:sqlite";
import { type Clock, systemClock } from "@keel-kit/base";
import { type Logger, noopLogger } from "@keel-kit/log";
import { err, ok, type Result } from "@keel-kit/result";
import { InvariantError } from "@keel-kit/result/invariant";
import { type OpenFailure, SqliteFailures, sqliteCodeOf } from "./failures.ts";
import { pragma } from "./pragma.ts";

export interface OpenOptions {
  /** The database file, on a volume the app owns. Its directory must exist. */
  path: string;
  /**
   * How long a statement waits for a lock held by another connection before SQLITE_BUSY; whole ms, >= 0.
   * The open itself waits up to this long for the switch to WAL, then returns `busy`. SQLite counts the
   * sleeps it asks for, not the time that passes, so a real wait runs past it: measured about 2x at 5 s,
   * 2.5x to 3x at 1 s and 5x to 8x below 100 ms.
   */
  busyTimeoutMs: number;
  /** NORMAL is durable across an app crash in WAL mode; FULL also across a power loss. */
  synchronous: "NORMAL" | "FULL";
  foreignKeys: boolean;
  /** Opens without write access. The database must already exist and be in WAL mode. */
  readOnly?: boolean;
  /** Times the open's wait for the switch to WAL; base's `systemClock()` by default. Only `now` is read. */
  clock?: Pick<Clock, "now">;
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

/** The switch to WAL gave up on a lock held elsewhere, after waiting `waitedMs`. */
interface StillBusy {
  waitedMs: number;
}

/**
 * Switches the journal to WAL and returns the mode SQLite reports. SQLite skips the busy handler when this
 * pragma meets a write lock held by another connection (it already holds a read lock, and waiting could
 * deadlock), so SQLITE_BUSY comes back at once. This waits for that lock with a statement the busy handler
 * does cover (BEGIN IMMEDIATE, or a read on a read-only connection) and tries again, until busyTimeoutMs has
 * passed on the clock. busy_timeout is set to the time left before each wait and restored afterwards.
 */
function switchToWal(
  db: DatabaseSync,
  o: OpenOptions,
  clock: Pick<Clock, "now">,
  log: Logger,
): { mode: unknown } | StillBusy {
  const start = clock.now();
  let logged = false;
  try {
    for (;;) {
      try {
        return { mode: pragma(db, "journal_mode = WAL") };
      } catch (error) {
        if (sqliteCodeOf(error) !== "SQLITE_BUSY") throw error;
      }
      const waitedMs = clock.now() - start;
      const leftMs = Math.ceil(o.busyTimeoutMs - waitedMs);
      if (leftMs <= 0) return { waitedMs };
      if (!logged) {
        log.info("sqlite.open_waiting", { path: o.path, code: "SQLITE_BUSY" });
        logged = true;
      }
      db.exec(`PRAGMA busy_timeout = ${leftMs}`);
      try {
        if (o.readOnly === true) {
          db.prepare("SELECT count(*) FROM sqlite_schema").get();
        } else {
          db.exec("BEGIN IMMEDIATE");
          db.exec("ROLLBACK");
        }
      } catch (error) {
        if (sqliteCodeOf(error) !== "SQLITE_BUSY") throw error;
      }
    }
  } finally {
    if (db.isTransaction) db.exec("ROLLBACK");
    db.exec(`PRAGMA busy_timeout = ${o.busyTimeoutMs}`);
  }
}

/**
 * Opens the database at `o.path` and sets it up: busy_timeout first, then journal_mode=WAL always,
 * synchronous and foreign_keys. The switch to WAL waits up to busyTimeoutMs for a lock held by another
 * connection, read or write, and returns `busy` if it is still held then: a short-lived state, so opening
 * again later can succeed. A file that cannot be opened, is not a database, or stays out of WAL (a read-only
 * open of a database in another journal mode) is `unusable`. On a failure the connection is closed again. An
 * empty path or `:memory:` is a bug: they cannot run WAL.
 */
export function openDatabase(o: OpenOptions, logger?: Logger): Result<DatabaseSync, OpenFailure> {
  checkOptions(o);
  const log = logger ?? noopLogger;
  const readOnly = o.readOnly ?? false;
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(o.path, { readOnly });
    // Integers are checked above, and the other values come from closed sets: nothing user-supplied is
    // spliced into the statements.
    db.exec(`PRAGMA busy_timeout = ${o.busyTimeoutMs}`);
    const switched = switchToWal(db, o, o.clock ?? systemClock(), log);
    if ("waitedMs" in switched) {
      db.close();
      log.warn("sqlite.open_failed", {
        path: o.path,
        code: "SQLITE_BUSY",
        waitedMs: switched.waitedMs,
      });
      return err(
        SqliteFailures.make(
          "busy",
          `${o.path} stayed locked by another connection for ${switched.waitedMs} ms (busyTimeoutMs ${o.busyTimeoutMs}); opening again later can succeed`,
          { path: o.path, waitedMs: switched.waitedMs },
        ),
      );
    }
    const mode = switched.mode;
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
