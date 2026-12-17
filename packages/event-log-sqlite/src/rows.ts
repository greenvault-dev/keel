import type { DatabaseSync, SQLOutputValue } from "node:sqlite";
import type { Entry, Head } from "@keel-kit/event-log";
import { invariant } from "@keel-kit/result";
import type { Tables } from "./migration.ts";

type Row = Record<string, SQLOutputValue>;

export function numberOf(row: Row, column: string): number {
  const value = row[column];
  invariant(typeof value === "number", `Expected a number in log column ${column}`);
  return value;
}

function textOf(row: Row, column: string): string {
  const value = row[column];
  invariant(typeof value === "string", `Expected text in log column ${column}`);
  return value;
}

export function entryOf<B>(row: Row): Entry<B> {
  // The log preserves the original body and version, including tombstones. Readers
  // use the owning registry to parse or upgrade it.
  const body: B = JSON.parse(textOf(row, "body"));
  const entry: Entry<B> = {
    seq: numberOf(row, "seq"),
    pos: numberOf(row, "pos"),
    at: numberOf(row, "at"),
    v: numberOf(row, "v"),
    body,
  };
  if (row.key !== null) {
    entry.key = textOf(row, "key");
    entry.rev = numberOf(row, "rev");
  }
  if (row.field !== null) entry.field = textOf(row, "field");
  return entry;
}

export function headOf(db: DatabaseSync, t: Tables, scope: string): Head {
  const row = db
    .prepare(`SELECT * FROM ${t.heads} WHERE scope IN ('', ?) ORDER BY scope DESC LIMIT 1`)
    .get(scope);
  invariant(row !== undefined, "Missing initial log epoch");
  return {
    epoch: textOf(row, "epoch"),
    seq: numberOf(row, "seq"),
    floor: numberOf(row, "floor"),
    size: numberOf(row, "size"),
    gone: row.gone_at !== null,
  };
}

export function saveHead(
  db: DatabaseSync,
  t: Tables,
  scope: string,
  head: Head,
  goneAt: number | null,
): void {
  db.prepare(`INSERT INTO ${t.heads} (scope, epoch, seq, floor, size, gone_at)
    VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (scope) DO UPDATE SET
    epoch = excluded.epoch, seq = excluded.seq, floor = excluded.floor,
    size = excluded.size, gone_at = excluded.gone_at`).run(
    scope,
    head.epoch,
    head.seq,
    head.floor,
    head.size,
    goneAt,
  );
}
