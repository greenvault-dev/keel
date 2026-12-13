// Pruning: one statement for one scope (LogWriter.prune) and for a batch of scopes (pruneAll).

import { checkFinite, TOMBSTONE_TYPE } from "@keel-kit/event-log";
import type { Queryable } from "@keel-kit/pg-kit";
import { InvariantError } from "@keel-kit/result";
import { type LogTables, logTables, type PgLogNames } from "./names.ts";
import { msToTime, num } from "./rows.ts";

/**
 * Prunes the given scopes in one statement and returns, per scope that lost entries, how many it lost
 * and its new floor. The head rows are locked first and the entries are found through them, so no
 * writer interleaves. An entry goes when its seq is below `seq` or its time below `atMs`. An append is
 * deleted; a keyed entry keeps its row without a body, holding the key's rev, pos and whether it was
 * a tombstone until the key lands again. A row that a concurrent writer replaced is left alone, and
 * floor and size follow only the rows actually removed.
 */
export async function pruneScopes(
  q: Queryable,
  t: LogTables,
  scopes: readonly string[],
  before: { seq?: number; atMs?: number },
): Promise<Map<string, { removed: number; floor: number }>> {
  const out = new Map<string, { removed: number; floor: number }>();
  if (scopes.length === 0 || (before.seq === undefined && before.atMs === undefined)) return out;
  const { rows } = await q.query<{ scope: string; floor: unknown; removed: unknown }>(
    `with h as (
       select scope from ${t.heads} where scope = any($1::text[]) and gone_at is null
       order by scope for update
     ),
     v as (
       select e.scope, e.seq, e.key from h cross join lateral (
         select x.scope, x.seq, x.key from ${t.entries} x
         where x.scope = h.scope and x.body is not null
           and (x.seq < $2::bigint or x.at < ${msToTime("$3")})
       ) e
     ),
     d as (
       delete from ${t.entries} e using v
       where v.key is null and e.scope = v.scope and e.seq = v.seq
       returning e.scope, e.seq
     ),
     k as (
       update ${t.entries} e set body = null, field = null, removed = e.type = $4
       from v where v.key is not null and e.scope = v.scope and e.seq = v.seq
       returning e.scope, e.seq
     ),
     gone as (
       select scope, max(seq) as top, count(*) as n
       from (select scope, seq from d union all select scope, seq from k) as r group by scope
     )
     update ${t.heads} hd set floor = greatest(hd.floor, gone.top), size = hd.size - gone.n
     from gone where hd.scope = gone.scope
     returning hd.scope, hd.floor, gone.n as removed`,
    [scopes, before.seq ?? null, before.atMs ?? null, TOMBSTONE_TYPE],
  );
  for (const row of rows) out.set(row.scope, { removed: num(row.removed), floor: num(row.floor) });
  return out;
}

/**
 * Prunes every scope of the log: entries written more than `olderThanMs` ago, `batch` scopes per
 * statement, and producer rows idle as long, so a producer id must be unique per run. Age is measured
 * against the database clock, read once at the start; the store writes times from its injected clock,
 * so the two must agree in production. Register it as a periodic task. Under row-level security it
 * needs a role that bypasses it, because it reads every scope; a role held to a policy on any of the
 * log's tables gets InvariantError before anything is pruned.
 */
export async function pruneAll(
  q: Queryable,
  n: PgLogNames,
  o: { olderThanMs: number; batch: number },
): Promise<{ removed: number; scopes: number }> {
  if (!(checkFinite(o.olderThanMs, "olderThanMs") >= 0)) {
    throw new InvariantError("olderThanMs is at least 0");
  }
  if (!(Number.isSafeInteger(o.batch) && o.batch >= 1)) {
    throw new InvariantError("batch is a whole number from 1");
  }
  const t = logTables(n);
  const { rows } = await q.query<{ cutoff: unknown; held: string[] }>(
    `select extract(epoch from now()) * 1000 - $1::float8 as cutoff,
       array(select r.name from unnest($2::text[]) as r(name)
             where row_security_active(r.name::regclass)) as held`,
    [o.olderThanMs, [t.heads, t.entries, t.producers]],
  );
  const held = rows[0]?.held ?? [];
  if (held.length > 0) {
    throw new InvariantError(
      `pruneAll runs as a role held to row-level security on ${held.join(", ")}: it would see ` +
        "no scope and prune nothing. Run it as a role that bypasses row-level security " +
        "(BYPASSRLS or a superuser), or as the tables' owner when they are not FORCEd",
    );
  }
  const cutoff = num(rows[0]?.cutoff);
  let removed = 0;
  let scopes = 0;
  let last = "";
  for (;;) {
    const page = await q.query<{ scope: string }>(
      `select scope from ${t.heads} where scope > $1 and gone_at is null order by scope limit $2`,
      [last, o.batch],
    );
    const names = page.rows.map((r) => r.scope);
    const tail = names.at(-1);
    if (tail === undefined) break;
    const result = await pruneScopes(q, t, names, { atMs: cutoff });
    for (const r of result.values()) {
      removed += r.removed;
      scopes += 1;
    }
    last = tail;
    if (names.length < o.batch) break;
  }
  await q.query(`delete from ${t.producers} where seen_at < ${msToTime("$1")}`, [cutoff]);
  return { removed, scopes };
}
