// The write path: one batch landed inside a transaction someone else owns. pgLogStore runs it in its own
// transaction; writeInTx runs it in the caller's.
import {
  type Change,
  type Entry,
  type Head,
  type PrunedKey,
  planWrites,
  type StoreConfig,
  TOMBSTONE_TYPE,
  type TypedBody,
  type Write,
  type WriteOptions,
  type WriteOutcome,
} from "@keel-kit/event-log";
import type { Queryable } from "@keel-kit/pg-kit";
import { InvariantError } from "@keel-kit/result";
import {
  checkBody,
  checkName,
  checkScope,
  type LogTables,
  logTables,
  type PgLogNames,
} from "./names.ts";
import { ENTRY_COLUMNS, type EntryRow, entryOf, lockHead, msToTime, num } from "./rows.ts";
import { noticePayload } from "./wakeups.ts";

// KEPT COPY of event-log's producer rule (types.ts WriteOptions, memoryLogStore's duplicate check):
// event-log states it but exports no helper. This copy adds what Postgres needs on top: the id is a
// name this package can store (checkName). Replace the shared part with event-log's helper once it
// exports one.
function checkProducer(o: WriteOptions | undefined): { id: string; batch: number } | undefined {
  const p = o?.producer;
  if (p === undefined) return undefined;
  checkName(p.id, "a producer id");
  if (!Number.isSafeInteger(p.batch))
    throw new InvariantError(`producer batch ${p.batch} is not whole`);
  return p;
}

/**
 * Checks that Postgres can store every write of a batch: keys are names (checkName), an extend's field
 * and every body string hold no U+0000 or lone surrogate. Runs before any of the batch reaches SQL.
 */
function checkWrites<B>(writes: readonly Write<B>[]): void {
  for (const w of writes) {
    if (w.op !== "append") checkName(w.key, "a key");
    if (w.op === "extend") checkBody(w.field);
    if (w.op !== "remove") checkBody(w.body);
  }
}

/** Whether the producer already landed this batch or a later one. Runs after the head lock. */
async function isDuplicate(
  q: Queryable,
  t: LogTables,
  scope: string,
  p: { id: string; batch: number } | undefined,
): Promise<boolean> {
  if (p === undefined) return false;
  const { rows } = await q.query<{ last_batch: unknown }>(
    `select last_batch from ${t.producers} where scope = $1 and producer = $2`,
    [scope, p.id],
  );
  const last = rows[0];
  return last !== undefined && p.batch <= num(last.last_batch);
}

/** The live entry of a key, as writeWith's plan sees it: undefined for absent, pruned or removed keys. */
export async function liveEntry<B>(
  q: Queryable,
  t: LogTables,
  scope: string,
  key: string,
): Promise<Entry<B> | undefined> {
  const { rows } = await q.query<EntryRow>(
    `select ${ENTRY_COLUMNS} from ${t.entries} e
     where e.scope = $1 and e.key = $2 and e.body is not null and e.type <> $3`,
    [scope, key, TOMBSTONE_TYPE],
  );
  const row = rows[0];
  return row === undefined ? undefined : entryOf<B>(row);
}

/**
 * Lands `writes` on a scope whose head row the transaction holds. The writer rules are event-log's
 * planWrites; this function loads what it needs and stores what it planned. A pure extend of a key is
 * stored by concatenating the new text onto the stored field in SQL, so the growing value is never sent
 * back; every other landing replaces the key's row. The head, the producer and the notification go out
 * in one statement at the end.
 */
async function land<B extends TypedBody>(
  q: Queryable,
  t: LogTables,
  cfg: StoreConfig<B>,
  scope: string,
  head: Head,
  writes: readonly Write<B>[],
  producer: { id: string; batch: number } | undefined,
): Promise<WriteOutcome<B>> {
  const at = cfg.clock.now();
  const keys = [...new Set(writes.flatMap((w) => (w.op === "append" ? [] : [w.key])))];
  const held = new Map<string, Entry<B>>();
  const pruned = new Map<string, PrunedKey>();
  if (keys.length > 0) {
    const { rows } = await q.query<EntryRow>(
      `select ${ENTRY_COLUMNS} from ${t.entries} e where e.scope = $1 and e.key = any($2::text[])`,
      [scope, keys],
    );
    for (const row of rows) {
      if (row.key === null) continue;
      if (row.body === null) {
        pruned.set(row.key, {
          rev: num(row.rev),
          pos: num(row.pos),
          removed: row.removed === true,
        });
      } else held.set(row.key, entryOf<B>(row));
    }
  }
  const planned = planWrites({
    writes,
    held: (key) => held.get(key),
    pruned: (key) => pruned.get(key),
    seq: head.seq,
    at,
    versionOf: (b) => cfg.versionOf(b),
  });

  const replaced: Entry<B>[] = [];
  const extended: {
    key: string;
    seq: number;
    rev: number;
    field: string;
    v: number;
    text: string;
  }[] = [];
  let grown = 0;
  planned.entries.forEach((entry, i) => {
    const change: Change<B> | undefined = planned.changes[i];
    if (entry.key === undefined || !held.has(entry.key)) grown += 1;
    if (change?.kind === "delta") {
      const text: unknown = Reflect.get(change.body, change.field);
      if (typeof text !== "string") throw new InvariantError("a delta lost its text");
      extended.push({
        key: change.key,
        seq: change.seq,
        rev: change.rev,
        field: change.field,
        v: entry.v,
        text,
      });
    } else replaced.push(entry);
  });

  if (replaced.length > 0) {
    await q.query(
      `insert into ${t.entries} (scope, seq, pos, key, rev, field, at, v, body)
       select $1, x.seq, x.pos, x.key, x.rev, x.field, ${msToTime("$2")}, x.v, x.body
       from jsonb_to_recordset($3::jsonb)
         as x(seq bigint, pos bigint, key text, rev bigint, field text, v bigint, body jsonb)
       on conflict (scope, key) where key is not null do update set
         seq = excluded.seq, pos = excluded.pos, rev = excluded.rev, field = excluded.field,
         at = excluded.at, v = excluded.v, body = excluded.body, removed = null`,
      [
        scope,
        at,
        JSON.stringify(
          replaced.map((e) => ({
            seq: e.seq,
            pos: e.pos,
            key: e.key ?? null,
            rev: e.rev ?? null,
            field: e.field ?? null,
            v: e.v,
            body: e.body,
          })),
        ),
      ],
    );
  }
  if (extended.length > 0) {
    const { rowCount } = await q.query(
      `update ${t.entries} e set seq = x.seq, rev = x.rev, field = x.field, at = ${msToTime("$2")},
         v = x.v, body = jsonb_set(e.body, array[x.field], to_jsonb(coalesce(e.body ->> x.field, '') || x.text))
       from jsonb_to_recordset($3::jsonb)
         as x(key text, seq bigint, rev bigint, field text, v bigint, text text)
       where e.scope = $1 and e.key = x.key`,
      [scope, at, JSON.stringify(extended)],
    );
    if (rowCount !== extended.length) throw new InvariantError("an extended key lost its row");
  }

  const moved = planned.seq > head.seq;
  const parts: string[] = [];
  const params: unknown[] = [scope];
  if (moved) {
    params.push(planned.seq, grown);
    parts.push(
      `h as (update ${t.heads} set seq = $2, size = size + $3 where scope = $1 returning seq)`,
    );
  }
  if (producer !== undefined) {
    params.push(producer.id, producer.batch, at);
    const [id, batch, time] = [params.length - 2, params.length - 1, params.length];
    parts.push(
      `p as (insert into ${t.producers} (scope, producer, last_batch, seen_at)
         values ($1, $${id}, $${batch}, ${msToTime(`$${time}`)})
         on conflict (scope, producer) do update set last_batch = excluded.last_batch, seen_at = excluded.seen_at
         returning 1)`,
    );
  }
  if (parts.length > 0) {
    let tail = "select 1";
    if (moved) {
      params.push(t.channel, noticePayload({ scope, seq: planned.seq }));
      tail = `select pg_notify($${params.length - 1}, $${params.length})`;
    }
    await q.query(`with ${parts.join(", ")} ${tail}`, params);
  }

  return {
    status: "landed",
    from: head.seq,
    seqs: planned.seqs,
    head: { ...head, seq: planned.seq, size: head.size + grown },
    changes: planned.changes,
  };
}

/**
 * The write path shared by writeInTx, pgLogStore.write and pgLogStore.writeWith. `writes` is the batch,
 * checked before any SQL runs, or writeWith's plan, whose batch is checked once it returns.
 */
export async function writeLocked<B extends TypedBody>(
  q: Queryable,
  t: LogTables,
  cfg: StoreConfig<B>,
  scope: string,
  writes:
    | readonly Write<B>[]
    | ((get: (key: string) => Promise<Entry<B> | undefined>) => Promise<readonly Write<B>[]>),
  o: WriteOptions | undefined,
): Promise<WriteOutcome<B>> {
  checkScope(scope);
  const producer = checkProducer(o);
  if (typeof writes !== "function") checkWrites(writes);
  const head = await lockHead(q, t, scope);
  if (head.gone) return { status: "scope_gone" };
  if (await isDuplicate(q, t, scope, producer)) return { status: "duplicate", head };
  let batch: readonly Write<B>[];
  if (typeof writes === "function") {
    batch = await writes((key) => liveEntry<B>(q, t, scope, checkName(key, "a key")));
    checkWrites(batch);
  } else batch = writes;
  return land(q, t, cfg, scope, head, batch, producer);
}

/**
 * Lands a batch inside the caller's transaction and returns its outcome. It never begins, commits or
 * rolls back: the seqs, the producer's batch and the notification exist only if the caller commits.
 * It locks the scope's head row, so call it last in a short transaction, after `sink.prepare()`, and
 * hand the outcome to `sink.announce()` after the commit. Run it at READ COMMITTED: under REPEATABLE
 * READ or SERIALIZABLE a concurrent writer to the scope makes it fail with 40001, and the caller
 * retries the transaction.
 */
export function writeInTx<B extends TypedBody>(
  tx: Queryable,
  n: PgLogNames,
  cfg: StoreConfig<B>,
  scope: string,
  writes: readonly Write<B>[],
  o?: WriteOptions,
): Promise<WriteOutcome<B>> {
  return writeLocked(tx, logTables(n), cfg, scope, writes, o);
}
