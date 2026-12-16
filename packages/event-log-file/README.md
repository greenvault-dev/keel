# @keel-kit/event-log-file

## Purpose

Keep a small event log across restarts in a local directory with one writer. Each scope has a SHA-256 directory, a journal of complete batches and an atomic head cache.

## Install

Install `@keel-kit/event-log-file` with its peers on Node. Give the app exclusive control of the data directory.

## API

Run this ES module to write a batch and reopen it.

```js
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { systemClock } from "@keel-kit/base";
import { fileLogStore } from "@keel-kit/event-log-file";

const dir = mkdtempSync(join(tmpdir(), "events-"));
async function open() {
  const result = await fileLogStore({
    dir, clock: systemClock(), versionOf: () => 1, fsync: true,
    compact: { supersededRatio: 0.5, minBytes: 4096 },
    writerLock: { liveness: { mode: "pid" } },
  });
  if (!result.ok) throw new Error(result.error.kind);
  return result.value;
}
const writer = await open();
await writer.write("activity", [{ op: "append", body: { type: "paired" } }]);
await writer.close();
const reader = await open();
console.log((await reader.head("activity")).seq === 1);
await reader.close();
```

## Seams

Use the store with event-log's hub. Supply the application's body version lookup and a clock. The writer lock uses file-lock. Choose `in_process_only` only when the process has exclusive access. Await outstanding operations before closing. On a storage failure close and reopen before retrying with the same producer and batch.

## Testing

The reader, store and hub suites come from `@keel-kit/event-log/testing`. File tests also simulate a stale head, a partial last line and an abandoned rewrite.

## Lessons

A newline commits a whole batch. Opening truncates a partial tail and compacts complete records. Pruning keeps key history, including revisions. Dropping a scope persists a marker. A new directory starts a new epoch. The index fits in memory and file operations are synchronous. Use a database for large logs or concurrent writers.
