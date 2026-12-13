// The migration runner on one connection, shared by runMigrations and openPlane.
import { type Clock, sleep } from "@keel-kit/base";
import type { Logger } from "@keel-kit/log";
import { InvariantError } from "@keel-kit/result";
import type { ClientBase } from "pg";
import type { Queryable } from "../index.ts";
import type { Applier, MigrateResult } from "../migrate.ts";
import { checkLockKey, errorText, rollbackQuietly } from "./sql.ts";

export interface RunOptions {
  readonly lockKey: bigint;
  readonly appliers: readonly Applier[];
  readonly lockWaitMs: number;
  readonly lockTimeout: string;
  readonly statementTimeout: string;
  readonly clock: Clock;
  readonly logger: Logger;
}

/**
 * Every index marked INVALID in this database, for example by a failed CREATE INDEX CONCURRENTLY, as
 * `schema.index` (each part quoted only when it needs it, as quote_ident does) in name order. The
 * name is always schema-qualified, whatever the session's search_path, so one index reads the same in
 * every report. An index that a concurrent build is still creating is INVALID too until it ends.
 */
export async function invalidIndexes(q: Queryable): Promise<string[]> {
  const { rows } = await q.query<{ name: string }>(
    `select quote_ident(n.nspname) || '.' || quote_ident(c.relname) as name
       from pg_index i
       join pg_class c on c.oid = i.indexrelid
       join pg_namespace n on n.oid = c.relnamespace
      where not i.indisvalid
      order by 1`,
  );
  return rows.map((r) => r.name);
}

/** How often a waiting runner tries the lock again. */
const LOCK_POLL_MS = 100;

/**
 * Takes the session advisory lock, trying again every 100 ms on the clock for at most lockWaitMs (0
 * tries once). A waiter never blocks inside pg_advisory_lock: a statement left waiting there keeps a
 * snapshot open, and CREATE INDEX CONCURRENTLY in the holder's migration waits for every older
 * snapshot, so the two would deadlock.
 */
async function lock(
  c: ClientBase,
  key: string,
  lockWaitMs: number,
  clock: Clock,
): Promise<boolean> {
  const deadline = clock.now() + lockWaitMs;
  for (;;) {
    const { rows } = await c.query<{ locked: boolean }>(
      "select pg_try_advisory_lock($1::bigint) as locked",
      [key],
    );
    if (rows[0]?.locked === true) return true;
    const remaining = deadline - clock.now();
    if (remaining <= 0) return false;
    await sleep(Math.min(LOCK_POLL_MS, remaining), { clock });
  }
}

/**
 * A `failed` result for the connection or the lock: before any applier ran (nothing applied), or at
 * the unlock, after the run applied `applied`.
 */
export function connectionFailed(e: unknown, applied: readonly string[] = []): MigrateResult {
  return {
    status: "failed",
    applier: "",
    error: errorText(e),
    applied: [...applied],
    invalidIndexes: [],
  };
}

/**
 * The bugs a run refuses, checked before any connection is opened, so they throw whether or not the
 * database answers: lockWaitMs not a whole number >= 0, a lock key outside int64, and two appliers
 * with one name. Returns the key as the text bound to `$n::bigint`.
 */
export function checkRunOptions(
  o: Pick<RunOptions, "lockKey" | "appliers" | "lockWaitMs">,
): string {
  if (!(Number.isInteger(o.lockWaitMs) && o.lockWaitMs >= 0)) {
    throw new InvariantError("lockWaitMs is a whole number >= 0");
  }
  const key = checkLockKey(o.lockKey);
  const names = new Set(o.appliers.map((a) => a.name));
  if (names.size !== o.appliers.length) throw new InvariantError("applier names must be unique");
  return key;
}

/**
 * Runs the appliers in order under the session advisory lock on c. `clean` is false when the lock may
 * still be held or the session may be in an unknown state, so a pooled connection must be destroyed.
 * A failing applier's transaction is rolled back before anything else runs, so the follow-up queries
 * and the unlock work. When the unlock still fails (the connection broke), an `applied`, `current` or
 * `drift` result becomes `failed` with the unlock's error: the caller must not trust the session.
 */
export async function runOnClient(
  c: ClientBase,
  o: RunOptions,
): Promise<{ result: MigrateResult; clean: boolean }> {
  const key = checkRunOptions(o);
  const started = o.clock.now();
  let locked: boolean;
  try {
    locked = await lock(c, key, o.lockWaitMs, o.clock);
  } catch (e) {
    o.logger.error("pg.migrate.failed", { applier: "", err: e });
    return { result: connectionFailed(e), clean: false };
  }
  if (!locked) {
    o.logger.warn("pg.migrate.lock_wait_exceeded", { lockWaitMs: o.lockWaitMs });
    return { result: { status: "lock_wait_exceeded" }, clean: true };
  }
  const unlock = async (): Promise<{ ok: true } | { ok: false; cause: unknown }> => {
    try {
      await c.query("select pg_advisory_unlock($1::bigint)", [key]);
      return { ok: true };
    } catch (cause) {
      return { ok: false, cause };
    }
  };
  let result: MigrateResult;
  try {
    result = await runLocked(c, o, started);
  } catch (e) {
    await rollbackQuietly(c);
    await unlock();
    throw e;
  }
  const unlocked = await unlock();
  if (unlocked.ok) return { result, clean: true };
  o.logger.error("pg.migrate.unlock_failed", { err: unlocked.cause });
  if (result.status === "failed") return { result, clean: false };
  // The run's changes are committed; only the session is not to be trusted.
  const applied = result.status === "applied" ? result.ids : [];
  return { result: connectionFailed(unlocked.cause, applied), clean: false };
}

async function runLocked(c: ClientBase, o: RunOptions, started: number): Promise<MigrateResult> {
  const drifted: string[] = [];
  for (const applier of o.appliers) {
    if (applier.drift === undefined) continue;
    try {
      drifted.push(...(await applier.drift(c)));
    } catch (e) {
      return failed(c, o, { applier: applier.name, applied: [] }, e);
    }
  }
  if (drifted.length > 0) {
    o.logger.error("pg.migrate.drift", { ids: drifted });
    return { status: "drift", ids: drifted };
  }
  const applied: string[] = [];
  for (const applier of o.appliers) {
    let pending: string[];
    try {
      pending = await applier.pending(c);
    } catch (e) {
      return failed(c, o, { applier: applier.name, applied }, e);
    }
    if (pending.length === 0) continue;
    try {
      const ids = await applier.apply(c, {
        lockTimeout: o.lockTimeout,
        statementTimeout: o.statementTimeout,
      });
      applied.push(...ids);
      o.logger.info("pg.migrate.applied", { applier: applier.name, ids });
    } catch (e) {
      // An applier that threw inside its own transaction leaves the session aborted, where every
      // further statement fails: roll it back before asking which id is still pending.
      await rollbackQuietly(c);
      // apply runs in order and leaves the failed id pending: what left the pending list was applied
      // before the failure, and the first id still pending is the one that failed. When the list
      // cannot be read again (the connection broke), neither is known.
      const still = await applier.pending(c).catch(() => undefined);
      if (still !== undefined) {
        const left = new Set(still);
        const ids = pending.filter((id) => !left.has(id));
        if (ids.length > 0) {
          applied.push(...ids);
          o.logger.info("pg.migrate.applied", { applier: applier.name, ids });
        }
      }
      return failed(c, o, { applier: applier.name, id: still?.[0], applied }, e);
    }
  }
  if (applied.length === 0) return { status: "current" };
  o.logger.info("pg.migrate.done", { ids: applied, ms: o.clock.now() - started });
  return { status: "applied", ids: applied };
}

async function failed(
  c: ClientBase,
  o: RunOptions,
  at: { applier: string; id?: string | undefined; applied: readonly string[] },
  e: unknown,
): Promise<MigrateResult> {
  await rollbackQuietly(c);
  const invalid = await invalidIndexes(c).catch(() => []);
  o.logger.error("pg.migrate.failed", {
    applier: at.applier,
    id: at.id,
    applied: at.applied,
    invalidIndexes: invalid,
    err: e,
  });
  return {
    status: "failed",
    applier: at.applier,
    ...(at.id === undefined ? {} : { id: at.id }),
    error: errorText(e),
    applied: [...at.applied],
    invalidIndexes: invalid,
  };
}
