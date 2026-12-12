// The migration runner on one connection, shared by runMigrations and openPlane.
import { type Clock, sleep } from "@keel-kit/base";
import type { Logger } from "@keel-kit/log";
import { InvariantError } from "@keel-kit/result";
import type { ClientBase } from "pg";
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

/** Every index left INVALID in this database, for example by a failed CREATE INDEX CONCURRENTLY. */
export async function invalidIndexes(c: ClientBase): Promise<string[]> {
  const { rows } = await c.query<{ name: string }>(
    "select indexrelid::regclass::text as name from pg_index where not indisvalid order by 1",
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

/** A `failed` result for the connection or the lock: before any applier ran, or at the unlock. */
export function connectionFailed(e: unknown): MigrateResult {
  return { status: "failed", applier: "", error: errorText(e), invalidIndexes: [] };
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
  if (!(Number.isInteger(o.lockWaitMs) && o.lockWaitMs >= 0)) {
    throw new InvariantError("lockWaitMs is a whole number >= 0");
  }
  const key = checkLockKey(o.lockKey);
  const names = new Set(o.appliers.map((a) => a.name));
  if (names.size !== o.appliers.length) throw new InvariantError("applier names must be unique");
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
  return { result: connectionFailed(unlocked.cause), clean: false };
}

async function runLocked(c: ClientBase, o: RunOptions, started: number): Promise<MigrateResult> {
  const drifted: string[] = [];
  for (const applier of o.appliers) {
    if (applier.drift === undefined) continue;
    try {
      drifted.push(...(await applier.drift(c)));
    } catch (e) {
      return failed(c, o, applier.name, undefined, e);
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
      return failed(c, o, applier.name, undefined, e);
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
      // apply runs in order, so the first id still pending is the one that failed.
      const still = await applier.pending(c).catch(() => undefined);
      return failed(c, o, applier.name, still?.[0], e);
    }
  }
  if (applied.length === 0) return { status: "current" };
  o.logger.info("pg.migrate.done", { ids: applied, ms: o.clock.now() - started });
  return { status: "applied", ids: applied };
}

async function failed(
  c: ClientBase,
  o: RunOptions,
  applier: string,
  id: string | undefined,
  e: unknown,
): Promise<MigrateResult> {
  await rollbackQuietly(c);
  const invalid = await invalidIndexes(c).catch(() => []);
  o.logger.error("pg.migrate.failed", { applier, id, invalidIndexes: invalid, err: e });
  return {
    status: "failed",
    applier,
    ...(id === undefined ? {} : { id }),
    error: errorText(e),
    invalidIndexes: invalid,
  };
}
