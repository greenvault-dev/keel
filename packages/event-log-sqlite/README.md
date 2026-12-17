# @keel-kit/event-log-sqlite

## Purpose

Store a sequenced event log in a SQLite file owned by one Node process. Keyed updates collapse into one row per key. A batch commits its entries, scope head and producer watermark together, so a retry after a restart can safely reuse the same batch number.

## Install

Use Node 22.18.0 or later. Install `@keel-kit/event-log-sqlite` with `@keel-kit/event-log`, `@keel-kit/sqlite-kit`, `@keel-kit/base`, `@keel-kit/log`, `@keel-kit/result` and `zod`.

## API

Run this ES module to create a database, save a note and retry the batch after reopening. The retry returns `duplicate` and the page holds one entry.

```js
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { systemClock } from "@keel-kit/base";
import { composeVersionOf, defineEventTypes } from "@keel-kit/event-log";
import { sqliteLogMigration, sqliteLogStore } from "@keel-kit/event-log-sqlite";
import { createWriteGate, migrate, openDatabase } from "@keel-kit/sqlite-kit";
import { z } from "zod";

const path = join(mkdtempSync(join(tmpdir(), "notes-")), "events.db");
const prefix = "activity";
const clock = systemClock();
const notes = defineEventTypes({
  prefix: "notes.",
  version: 1,
  types: { "notes.saved": z.object({ type: z.literal("notes.saved"), text: z.string() }) },
});
const versionOf = composeVersionOf(notes);
const writes = [{ op: "upsert", key: "today", body: { type: "notes.saved", text: "Ready" } }];
const options = { producer: { id: "editor", batch: 1 } };

async function save() {
  const opened = openDatabase({ path, busyTimeoutMs: 1000, foreignKeys: true, synchronous: "FULL" });
  if (!opened.ok) throw new Error(opened.error.message);
  const db = opened.value;
  try {
    const migrated = migrate(db, [sqliteLogMigration({ prefix, id: 1 })]);
    if (!migrated.ok) throw new Error(migrated.error.message);
    const gate = createWriteGate(db, clock);
    const store = sqliteLogStore({ db, prefix, gate, clock, versionOf });
    const result = await store.write("inbox", writes, options);
    const page = await store.read("inbox", 0, { limit: 10, maxBytes: 4096 });
    console.log(result.status, page.entries.length);
  } finally {
    db.close();
  }
}

await save(); // landed 1
await save(); // duplicate 1
```

Add `sqliteLogMigration` to the application's ordered migration list with a fresh numeric ID. Use the same prefix for the migration and store. Prefixes match `[a-z_][a-z0-9_]*` and exclude `sqlite` and names beginning with `sqlite_`. Each prefix gets its own heads, entries and producers tables.

## Seams

`sqliteLogStore` implements `LogStore` from `@keel-kit/event-log`. Supply the database, clock and registry version lookup. The optional `newEpoch` supplies reset epochs. The optional logger receives reset and drop events. Await all operations before closing the database.

Pass the connection's `WriteGate` to reject mutations while frozen. Reads still work. A rejection carries the gate's `frozen` failure in `error.cause`. After thawing, retry with the same producer ID and batch number.

## Testing

The reader, store and hub contracts run against temporary files opened through `sqlite-kit`. Tests exercise reopening, freezing during a plan, rollback on a failed producer insert and concurrent operations on two connections.

## Lessons

Keep writers in one JavaScript runtime and route all mutations through this adapter. A `writeWith` plan reserves its scope while it awaits work. Use its `get` callback to inspect live keys. Waiting for another write to that scope inside the plan would deadlock. Only the synchronous commit holds the SQLite write lock.

Pruning discards bodies but retains each key's position, revision and removal state. Reset starts a fresh epoch and clears producers. Dropping permanently retires a scope. The empty scope in the heads table holds the starting epoch for unwritten scopes and is reserved for the adapter.
