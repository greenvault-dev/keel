import type { DatabaseSync } from "node:sqlite";
import { createKeyedLane, systemRandom } from "@keel-kit/base";
import {
  checkFinite,
  checkName,
  checkPageLimits,
  checkProducer,
  checkScope,
  checkWhole,
  checkWrites,
  type Head,
  type LogStore,
  type Page,
  type PageLimits,
  randomEpoch,
  type StoreConfig,
  TOMBSTONE_TYPE,
  type TypedBody,
  takePage,
  type WriteOutcome,
} from "@keel-kit/event-log";
import { type Logger, noopLogger } from "@keel-kit/log";
import { invariant } from "@keel-kit/result";
import { transaction, type WriteGate } from "@keel-kit/sqlite-kit";
import { tables } from "./migration.ts";
import { entryOf, headOf, numberOf, saveHead } from "./rows.ts";
import { checkBatch, land } from "./write.ts";

export { sqliteLogMigration } from "./migration.ts";

export interface SqliteLogStoreOptions<B> extends StoreConfig<B> {
  db: DatabaseSync;
  prefix: string;
  gate?: WriteGate;
  logger?: Logger;
}

// Share ordering across connections to the same file. A page may yield between chunks,
// so keep commits out of it. Readers can still run while a writeWith plan is waiting.
const makeLanes = () => ({ writers: createKeyedLane(), snapshots: createKeyedLane() });
const fileLanes = makeLanes();
const memoryLanes = new WeakMap<DatabaseSync, typeof fileLanes>();

function lanesFor(db: DatabaseSync, location: string | null) {
  if (location !== null) return fileLanes;
  // SQLite gives every in-memory database a null location. They are independent.
  let lanes = memoryLanes.get(db);
  if (!lanes) {
    lanes = makeLanes();
    memoryLanes.set(db, lanes);
  }
  return lanes;
}

/** A single-process log. The app owns the connection, migration list and optional gate. */
export function sqliteLogStore<B extends TypedBody>(o: SqliteLogStoreOptions<B>): LogStore<B> {
  const { db, prefix, gate, logger = noopLogger } = o;
  const t = tables(prefix);
  const location = db.location();
  const { writers, snapshots } = lanesFor(db, location);
  const keyOf = (scope: string) => JSON.stringify([location, prefix, scope]);
  const fallback = randomEpoch(systemRandom);
  const head = (scope: string) => headOf(db, t, scope);

  function writable(): void {
    const checked = gate?.check();
    if (checked && !checked.ok) throw new Error(checked.error.message, { cause: checked.error });
  }

  function commit<T>(scope: string, fn: () => T): Promise<T> {
    return snapshots.run(keyOf(scope), async () => {
      writable();
      return transaction(db, fn);
    });
  }

  function mutate<T>(scope: string, fn: () => T): Promise<T> {
    writable();
    return writers.run(keyOf(scope), () => commit(scope, fn));
  }

  function page(
    scope: string,
    window: boolean,
    bound: number | undefined,
    limits: PageLimits,
  ): Promise<Page<B>> {
    return snapshots.run(keyOf(scope), async () => {
      const current = head(scope);
      if (current.gone) return { head: current, entries: [], more: false };
      const { taken, more } = await takePage<B>(
        async (last, count) => {
          const from = (window ? last?.pos : last?.seq) ?? bound;
          const rows = window
            ? db
                .prepare(`SELECT * FROM ${t.entries} WHERE scope = ? AND body IS NOT NULL AND type <> ?
                ${from === undefined ? "" : "AND pos < ?"} ORDER BY pos DESC LIMIT ?`)
                .all(scope, TOMBSTONE_TYPE, ...(from === undefined ? [] : [from]), count)
            : db
                .prepare(`SELECT * FROM ${t.entries} WHERE scope = ? AND body IS NOT NULL AND seq > ?
                ORDER BY seq LIMIT ?`)
                .all(scope, from ?? 0, count);
          return rows.map(entryOf<B>);
        },
        limits,
        100, // Estimate to bound overfetch when the byte budget ends a page early.
      );
      return { head: current, entries: window ? taken.toReversed() : taken, more };
    });
  }

  function clear(scope: string, drop: boolean): Head {
    const current = head(scope);
    if (current.gone) return current;
    db.prepare(`DELETE FROM ${t.entries} WHERE scope = ?`).run(scope);
    db.prepare(`DELETE FROM ${t.producers} WHERE scope = ?`).run(scope);
    const next = drop
      ? { ...current, gone: true, size: 0 }
      : { epoch: o.newEpoch?.() ?? fallback(), seq: 0, floor: 0, size: 0, gone: false };
    saveHead(db, t, scope, next, drop ? o.clock.now() : null);
    logger.info(drop ? "event_log.sqlite.drop" : "event_log.sqlite.reset", { scope });
    return next;
  }

  return {
    async head(scope) {
      return head(checkScope(scope));
    },
    async read(scope, after, limits) {
      checkPageLimits(limits);
      return page(checkScope(scope), false, checkWhole(after, "read after"), limits);
    },
    async window(scope, limits) {
      checkPageLimits(limits);
      if (limits.beforePos !== undefined) checkWhole(limits.beforePos, "window beforePos");
      return page(checkScope(scope), true, limits.beforePos, limits);
    },
    async write(scope, writes, options) {
      checkScope(scope);
      const producer = checkProducer(options);
      checkWrites(writes, (b) => o.versionOf(b));
      return mutate(scope, () => land(db, t, o, scope, writes, producer));
    },
    async writeWith(scope, plan, options) {
      checkScope(scope);
      const producer = checkProducer(options);
      writable();
      return writers.run(keyOf(scope), async (): Promise<WriteOutcome<B>> => {
        writable();
        const state = checkBatch(db, t, scope, producer);
        if (state.status !== "ready") return state;
        // Never suspend inside a SQLite transaction. The writer lane protects the
        // plan's reads until commit, including against prune, reset and drop.
        const writes = await plan(async (key) => {
          checkName(key, "a key");
          const row = db
            .prepare(`SELECT * FROM ${t.entries}
            WHERE scope = ? AND key = ? AND body IS NOT NULL AND type <> ?`)
            .get(scope, key, TOMBSTONE_TYPE);
          return row && entryOf<B>(row);
        });
        checkWrites(writes, (b) => o.versionOf(b));
        return commit(scope, () => land(db, t, o, scope, writes, producer));
      });
    },
    async prune(scope, before) {
      checkScope(scope);
      if (before.seq !== undefined) checkWhole(before.seq, "prune before.seq");
      if (before.at !== undefined) checkFinite(before.at, "prune before.at");
      return mutate(scope, () => {
        const current = head(scope);
        if (current.gone || (before.seq === undefined && before.at === undefined)) {
          return { removed: 0, floor: current.floor };
        }
        const match = "scope = ? AND body IS NOT NULL AND (seq < ? OR at < ?)";
        const args = [scope, before.seq ?? null, before.at ?? null];
        const row = db
          .prepare(`SELECT MAX(seq) AS top, COUNT(*) AS n FROM ${t.entries} WHERE ${match}`)
          .get(...args);
        invariant(row, "Missing prune counts");
        const removed = numberOf(row, "n");
        if (!removed) return { removed, floor: current.floor };
        const floor = Math.max(current.floor, numberOf(row, "top"));
        db.prepare(`DELETE FROM ${t.entries} WHERE key IS NULL AND ${match}`).run(...args);
        db.prepare(`UPDATE ${t.entries} SET removed = (type = ?), body = NULL, field = NULL
          WHERE key IS NOT NULL AND ${match}`).run(TOMBSTONE_TYPE, ...args);
        saveHead(db, t, scope, { ...current, floor, size: current.size - removed }, null);
        return { removed, floor };
      });
    },
    async resetScope(scope) {
      return mutate(checkScope(scope), () => clear(scope, false));
    },
    async dropScope(scope) {
      await mutate(checkScope(scope), () => clear(scope, true));
    },
  };
}
