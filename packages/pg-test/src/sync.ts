// Concurrency helpers for database tests: a barrier that holds callers until all have arrived, and a count of
// advisory locks held in one database (pg_locks is server-wide, so it is always filtered).
import type { Queryable } from "@keel-kit/pg-kit";
import { InvariantError } from "@keel-kit/result";

/**
 * A one-shot barrier for `parties` callers: each arrive() resolves once the last party has arrived, all in
 * the same turn. Use it to start concurrent callers together, before their first statement. More arrivals
 * than parties is a bug. A party that holds a connection while it waits needs one of its own: with a pool
 * smaller than `parties` (a TestDatabase pool holds DEFAULT_POOL_MAX, 4, unless told otherwise) the last
 * parties wait for a connection the arrived ones never release, and the test hangs; size the pool with
 * `db.pool({ max: parties })`.
 */
export function barrier(parties: number): { arrive(): Promise<void> } {
  if (!(Number.isSafeInteger(parties) && parties >= 1)) {
    throw new InvariantError("a barrier needs a whole number of parties, at least 1");
  }
  let arrived = 0;
  let release!: () => void;
  const open = new Promise<void>((resolve) => {
    release = resolve;
  });
  return {
    arrive() {
      if (arrived >= parties) throw new InvariantError("more arrivals than the barrier's parties");
      arrived++;
      if (arrived === parties) release();
      return open;
    },
  };
}

const UINT32 = 0xffff_ffffn;

/**
 * How pg_locks shows an advisory lock taken with one bigint key: the high 32 bits as classid, the low 32
 * bits as objid (both unsigned), and objsubid 1.
 */
export function advisoryLockTag(key: bigint): { classid: string; objid: string } {
  if (key < -(2n ** 63n) || key > 2n ** 63n - 1n) {
    throw new InvariantError("an advisory lock key is a signed 64-bit integer");
  }
  const unsigned = BigInt.asUintN(64, key);
  return {
    classid: ((unsigned >> 32n) & UINT32).toString(),
    objid: (unsigned & UINT32).toString(),
  };
}

/**
 * The number of advisory locks granted in `database`, session and transaction locks alike; with
 * `lockKey`, only those on that bigint key.
 */
export async function locksHeld(
  q: Queryable,
  o: { database: string; lockKey?: bigint },
): Promise<number> {
  const base = `select count(*)::int as n from pg_locks l join pg_database d on d.oid = l.database
     where l.locktype = 'advisory' and l.granted and d.datname = $1`;
  if (o.lockKey === undefined) {
    const { rows } = await q.query<{ n: number }>(base, [o.database]);
    return rows[0]?.n ?? 0;
  }
  const tag = advisoryLockTag(o.lockKey);
  const { rows } = await q.query<{ n: number }>(
    `${base} and l.classid = $2::oid and l.objid = $3::oid and l.objsubid = 1`,
    [o.database, tag.classid, tag.objid],
  );
  return rows[0]?.n ?? 0;
}
