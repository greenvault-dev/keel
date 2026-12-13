// Rows to the log contract's shapes, and the SQL fragments every statement of this package shares.
import type { Entry, Head } from "@keel-kit/event-log";
import type { Queryable } from "@keel-kit/pg-kit";
import { InvariantError } from "@keel-kit/result";
import type { LogTables } from "./names.ts";

/** pg returns BIGINT and NUMERIC as text; every seq, pos, rev, v and time here is a safe integer or ms. */
export function num(v: unknown): number {
  const n = typeof v === "number" ? v : Number(v);
  if (!Number.isFinite(n)) throw new InvariantError("a log column held no number");
  return n;
}

/** Epoch ms (a parameter) as timestamptz, exact to the microsecond. */
export const msToTime = (param: string): string =>
  `('epoch'::timestamptz + ${param}::float8 * interval '1 millisecond')`;

/** A timestamptz column as epoch ms. */
export const timeToMs = (column: string): string => `(extract(epoch from ${column}) * 1000)`;

/** The columns entryOf reads, from the entries table aliased `e`. */
export const ENTRY_COLUMNS: string = `e.seq, e.pos, e.key, e.rev, e.field, ${timeToMs("e.at")} as at_ms, e.v, e.body, e.removed`;

export interface EntryRow {
  seq: unknown;
  pos: unknown;
  key: string | null;
  rev: unknown;
  field: string | null;
  at_ms: unknown;
  v: unknown;
  /** Null for a keyed entry that prune removed: the row keeps its rev and pos until the key lands again. */
  body: unknown;
  /** For a pruned keyed row: whether its last landing was a remove. */
  removed: boolean | null;
}

export function entryOf<B>(r: EntryRow): Entry<B> {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- stored bodies are the B the store wrote, or tombstones
  const body = r.body as B;
  const e: Entry<B> = { seq: num(r.seq), pos: num(r.pos), at: num(r.at_ms), v: num(r.v), body };
  if (r.key !== null) e.key = r.key;
  if (r.rev !== null) e.rev = num(r.rev);
  if (r.field !== null) e.field = r.field;
  return e;
}

/**
 * The epoch of a scope whose head row does not exist yet: 26 characters of [a-p] from the MD5
 * of the heads table's oid, its storage file (relfilenode) and the scope. Every process derives the same
 * one before the first write creates the row, so a reader that saw the empty scope keeps its epoch. A
 * recreated table and a TRUNCATE (which gives the table a new storage file) give new epochs, so a cursor
 * from before the wipe reads as a reset. A rewrite such as VACUUM FULL also changes the epoch of the
 * scopes never written, which a reader also sees as a reset of an empty scope. Deleting head rows does
 * not change it: head rows are never deleted (resetScope and dropScope keep them). `$1` is the scope.
 */
export const firstEpoch = (t: LogTables): string => {
  const heads = `'${t.heads}'::regclass`;
  return `left(translate(md5(${heads}::oid::text || ':' || pg_relation_filenode(${heads})::text || ':' || $1::text), '0123456789', 'ghijklmnop'), 26)`;
};

interface HeadRow {
  epoch: string;
  seq: unknown;
  floor: unknown;
  size: unknown;
  gone: boolean;
}

const headOf = (r: HeadRow): Head => ({
  epoch: r.epoch,
  seq: num(r.seq),
  floor: num(r.floor),
  size: num(r.size),
  gone: r.gone,
});

/** The head of a scope as the query's snapshot sees it; a scope never written is empty at seq 0. */
export async function selectHead(q: Queryable, t: LogTables, scope: string): Promise<Head> {
  const { rows } = await q.query<HeadRow>(
    `select coalesce(h.epoch, ${firstEpoch(t)}) as epoch, coalesce(h.seq, 0) as seq,
       coalesce(h.floor, 0) as floor, coalesce(h.size, 0) as size, h.gone_at is not null as gone
     from (select 1) as one left join ${t.heads} h on h.scope = $1`,
    [scope],
  );
  const row = rows[0];
  if (row === undefined) throw new InvariantError("the head query returned no row");
  return headOf(row);
}

/**
 * Locks the scope's head row for the rest of the transaction, creating it first when the scope was
 * never written. Every writer to the scope takes this lock first, so writes to one scope run one at a
 * time and commit in seq order, and writes to other scopes never wait.
 */
export async function lockHead(q: Queryable, t: LogTables, scope: string): Promise<Head> {
  const select = `select epoch, seq, floor, size, gone_at is not null as gone
    from ${t.heads} where scope = $1 for update`;
  const first = await q.query<HeadRow>(select, [scope]);
  const found = first.rows[0];
  if (found !== undefined) return headOf(found);
  await q.query(
    `insert into ${t.heads} (scope, epoch) values ($1, ${firstEpoch(t)}) on conflict (scope) do nothing`,
    [scope],
  );
  const again = (await q.query<HeadRow>(select, [scope])).rows[0];
  if (again === undefined) {
    // Only a transaction whose snapshot predates a concurrent first write gets here.
    throw new Error(
      "the scope's head row was created by a concurrent transaction this snapshot cannot see: retry the transaction",
    );
  }
  return headOf(again);
}
