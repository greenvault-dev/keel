// pgLogStore: event-log's LogStore on Postgres, every call in a transaction of the app's RLS scope.
import { systemRandom } from "@keel-kit/base";
import {
  checkFinite,
  checkPageLimits,
  checkScope,
  checkWhole,
  type Head,
  type LogStore,
  randomEpoch,
  type StoreConfig,
  TOMBSTONE_TYPE,
  type TypedBody,
  takePage,
} from "@keel-kit/event-log";
import { type Logger, noopLogger } from "@keel-kit/log";
import { currentSetting, type Queryable, settingsStatement } from "@keel-kit/pg-kit";
import { InvariantError } from "@keel-kit/result";
import { type LogTables, logTables, type PgLogNames } from "./names.ts";
import { pruneScopes } from "./prune.ts";
import { ENTRY_COLUMNS, type EntryRow, entryOf, lockHead, msToTime, selectHead } from "./rows.ts";
import { noticePayload } from "./wakeups.ts";
import { writeLocked } from "./write.ts";

/**
 * How many rows a page query fetches at a time. A page needs at most limit + 1 rows, but a byte budget
 * can end it after a few; an estimate, not measured.
 */
const PAGE_CHUNK = 100;

export interface PgLogStoreOptions<B> extends StoreConfig<B> {
  names: PgLogNames;
  logger?: Logger;
  /**
   * Runs fn in one transaction inside the app's row-level-security scope for `scope`. "read" is
   * expected to be REPEATABLE READ READ ONLY (pg-kit's withSettings with `snapshot`), so a page and its
   * head come from one snapshot; "write" READ COMMITTED, the isolation the head-row lock needs.
   */
  runInScope<T>(
    scope: string,
    mode: "read" | "write",
    fn: (tx: Queryable) => Promise<T>,
  ): Promise<T>;
  /**
   * The row-level-security setting runInScope sets to the scope: the `rls.setting` given to
   * logMigration. When given, every call first checks that the transaction's setting equals the scope
   * and throws InvariantError when it does not, instead of reading an empty scope through the policy.
   * Leave it out for tables without row-level security.
   */
  rls?: { setting: string };
}

function newEpochOf<B>(cfg: StoreConfig<B>): () => string {
  const fallback = randomEpoch(systemRandom);
  return () => {
    const epoch = cfg.newEpoch?.() ?? fallback();
    return epoch;
  };
}

/**
 * The log's store on Postgres. Writes to one scope serialize on its head row and different scopes
 * never wait on each other; each write commits its seqs, producer batch and `{scope, seq}` notification
 * together. Reads see one snapshot. A scope never written reads empty at seq 0, in the epoch its first
 * write will keep. resetScope and dropScope also notify, so hubs in other processes close their
 * subscribers.
 */
export function pgLogStore<B extends TypedBody>(o: PgLogStoreOptions<B>): LogStore<B> {
  const t: LogTables = logTables(o.names);
  const logger = o.logger ?? noopLogger;
  const newEpoch = newEpochOf(o);
  const cfg: StoreConfig<B> = o;
  const setting = o.rls?.setting;
  // pg-kit's rule for a custom setting name; the statement itself is not used.
  if (setting !== undefined) settingsStatement({ [setting]: "x" });

  /** runInScope, checking first that the transaction's RLS setting names the scope, when `rls` is given. */
  const inScope = <T>(
    scope: string,
    mode: "read" | "write",
    fn: (tx: Queryable) => Promise<T>,
  ): Promise<T> =>
    o.runInScope(scope, mode, async (tx) => {
      if (setting !== undefined) {
        const value = await currentSetting(tx, setting);
        if (value !== scope) {
          throw new InvariantError(
            `runInScope set ${setting} to ${value === undefined ? "nothing" : "another scope"}, ` +
              "not the scope of the call: row-level security would show it an empty scope and refuse its writes",
          );
        }
      }
      return fn(tx);
    });

  /** One page of `read` (seq after a bound) or `window` (pos below a bound, tombstones left out). */
  const page = (
    tx: Queryable,
    scope: string,
    kind: "read" | "window",
    bound: number | null,
    limits: { limit: number; maxBytes: number },
  ) =>
    takePage<B>(
      async (last, count) => {
        const text =
          kind === "read"
            ? `select ${ENTRY_COLUMNS} from ${t.entries} e
               where e.scope = $1 and e.body is not null and e.seq > $3::bigint
               order by e.seq limit $2`
            : `select ${ENTRY_COLUMNS} from ${t.entries} e
               where e.scope = $1 and e.body is not null and e.type <> $4
                 and ($3::bigint is null or e.pos < $3::bigint)
               order by e.pos desc limit $2`;
        const from = last === undefined ? bound : kind === "read" ? last.seq : last.pos;
        const params =
          kind === "read" ? [scope, count, from] : [scope, count, from, TOMBSTONE_TYPE];
        const { rows } = await tx.query<EntryRow>(text, params);
        return rows.map((r) => entryOf<B>(r));
      },
      limits,
      PAGE_CHUNK,
    );

  return {
    async read(scope, after, limits) {
      checkPageLimits(limits);
      checkScope(scope);
      checkWhole(after, "read after");
      return inScope(scope, "read", async (tx) => {
        const head = await selectHead(tx, t, scope);
        if (head.gone) return { entries: [], head, more: false };
        const { taken, more } = await page(tx, scope, "read", after, limits);
        return { entries: taken, head, more };
      });
    },
    async window(scope, w) {
      checkPageLimits(w);
      checkScope(scope);
      if (w.beforePos !== undefined) checkWhole(w.beforePos, "window beforePos");
      return inScope(scope, "read", async (tx) => {
        const head = await selectHead(tx, t, scope);
        if (head.gone) return { entries: [], head, more: false };
        const { taken, more } = await page(tx, scope, "window", w.beforePos ?? null, w);
        return { entries: taken.toReversed(), head, more };
      });
    },
    async head(scope) {
      checkScope(scope);
      return inScope(scope, "read", (tx) => selectHead(tx, t, scope));
    },
    async write(scope, writes, wo) {
      // The scope before runInScope, which sets it; the batch inside, before any of its SQL.
      checkScope(scope);
      return inScope(scope, "write", (tx) => writeLocked(tx, t, cfg, scope, writes, wo));
    },
    async writeWith(scope, plan, wo) {
      checkScope(scope);
      return inScope(scope, "write", (tx) => writeLocked(tx, t, cfg, scope, plan, wo));
    },
    async prune(scope, before) {
      checkScope(scope);
      if (before.seq !== undefined) checkWhole(before.seq, "prune before.seq");
      if (before.at !== undefined) checkFinite(before.at, "prune before.at");
      return inScope(scope, "write", async (tx) => {
        const pruned = await pruneScopes(tx, t, [scope], {
          ...(before.seq === undefined ? {} : { seq: before.seq }),
          ...(before.at === undefined ? {} : { atMs: before.at }),
        });
        const result = pruned.get(scope);
        if (result !== undefined) return result;
        return { removed: 0, floor: (await selectHead(tx, t, scope)).floor };
      });
    },
    async resetScope(scope) {
      checkScope(scope);
      return inScope(scope, "write", async (tx): Promise<Head> => {
        const head = await lockHead(tx, t, scope);
        if (head.gone) return head;
        const epoch = newEpoch();
        await tx.query(
          `with e as (delete from ${t.entries} where scope = $1),
                p as (delete from ${t.producers} where scope = $1),
                h as (update ${t.heads} set epoch = $2, seq = 0, floor = 0, size = 0 where scope = $1)
           select pg_notify($3, $4)`,
          [scope, epoch, t.channel, noticePayload({ scope, seq: 0, reset: true })],
        );
        logger.info("event_log.pg.reset", { scope });
        return { epoch, seq: 0, floor: 0, size: 0, gone: false };
      });
    },
    async dropScope(scope) {
      checkScope(scope);
      return inScope(scope, "write", async (tx) => {
        await lockHead(tx, t, scope);
        await tx.query(
          `with e as (delete from ${t.entries} where scope = $1),
                p as (delete from ${t.producers} where scope = $1),
                h as (update ${t.heads} set size = 0, gone_at = coalesce(gone_at, ${msToTime("$2")})
                      where scope = $1)
           select pg_notify($3, $4)`,
          [scope, cfg.clock.now(), t.channel, noticePayload({ scope, seq: 0, reset: true })],
        );
        logger.info("event_log.pg.drop", { scope });
      });
    },
  };
}

/**
 * The head of a scope, read with the caller's Queryable, inside the app's own snapshot. The entries
 * table's generated `type` column lets the same snapshot query entries by type.
 */
export function readHead(q: Queryable, n: PgLogNames, scope: string): Promise<Head> {
  return selectHead(q, logTables(n), checkScope(scope));
}
