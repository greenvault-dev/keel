import type { DatabaseSync } from "node:sqlite";
import {
  type Entry,
  type Head,
  isDuplicateBatch,
  type PrunedKey,
  planWrites,
  type StoreConfig,
  type TypedBody,
  type Write,
  type WriteOptions,
  type WriteOutcome,
} from "@keel-kit/event-log";
import type { Tables } from "./migration.ts";
import { entryOf, headOf, numberOf, saveHead } from "./rows.ts";

/** Check before invoking a plan, and again under the write lock when landing its result. */
export function checkBatch(
  db: DatabaseSync,
  t: Tables,
  scope: string,
  producer: WriteOptions["producer"],
): Exclude<WriteOutcome, { status: "landed" }> | { status: "ready"; head: Head } {
  const head = headOf(db, t, scope);
  if (head.gone) return { status: "scope_gone" };
  if (producer) {
    const row = db
      .prepare(`SELECT last_batch FROM ${t.producers} WHERE scope = ? AND producer = ?`)
      .get(scope, producer.id);
    if (isDuplicateBatch(row && numberOf(row, "last_batch"), producer.batch)) {
      return { status: "duplicate", head };
    }
  }
  return { status: "ready", head };
}

/** Only the batch's keys are read. planWrites asks about each distinct key once. */
export function land<B extends TypedBody>(
  db: DatabaseSync,
  t: Tables,
  cfg: StoreConfig<B>,
  scope: string,
  writes: readonly Write<B>[],
  producer: WriteOptions["producer"],
): WriteOutcome<B> {
  const state = checkBatch(db, t, scope, producer);
  if (state.status !== "ready") return state;
  const { head } = state;
  const at = cfg.clock.now();
  const select = db.prepare(`SELECT * FROM ${t.entries} WHERE scope = ? AND key = ?`);
  const seeds = new Map<string, PrunedKey>();
  const held = new Set<string>();
  const planned = planWrites({
    writes,
    seq: head.seq,
    at,
    versionOf: (body) => cfg.versionOf(body),
    held(key): Entry<B> | undefined {
      const row = select.get(scope, key);
      if (!row) return undefined;
      if (row.body === null) {
        seeds.set(key, {
          rev: numberOf(row, "rev"),
          pos: numberOf(row, "pos"),
          removed: row.removed === 1,
        });
        return undefined;
      }
      held.add(key);
      return entryOf<B>(row);
    },
    pruned: (key) => seeds.get(key),
  });
  const put = db.prepare(`INSERT INTO ${t.entries} (scope, seq, pos, key, rev, field, at, v, body)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (scope, key) WHERE key IS NOT NULL DO UPDATE SET
      seq = excluded.seq, pos = excluded.pos, rev = excluded.rev, field = excluded.field,
      at = excluded.at, v = excluded.v, body = excluded.body, removed = NULL`);
  let grown = 0;
  for (const e of planned.entries) {
    if (e.key === undefined || !held.has(e.key)) grown++;
    put.run(
      scope,
      e.seq,
      e.pos,
      e.key ?? null,
      e.rev ?? null,
      e.field ?? null,
      e.at,
      e.v,
      JSON.stringify(e.body),
    );
  }
  const next = { ...head, seq: planned.seq, size: head.size + grown };
  saveHead(db, t, scope, next, null);
  if (producer) {
    db.prepare(`INSERT INTO ${t.producers} (scope, producer, last_batch, seen_at)
      VALUES (?, ?, ?, ?) ON CONFLICT (scope, producer) DO UPDATE SET
      last_batch = excluded.last_batch, seen_at = excluded.seen_at`).run(
      scope,
      producer.id,
      producer.batch,
      at,
    );
  }
  return {
    status: "landed",
    from: head.seq,
    seqs: planned.seqs,
    head: next,
    changes: planned.changes,
  };
}
