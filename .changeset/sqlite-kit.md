---
"@keel-kit/sqlite-kit": minor
---

First release of sqlite-kit: node:sqlite for single-process apps. `openDatabase` sets busy_timeout, WAL,
synchronous and foreign_keys and returns `unusable` for a file it cannot use; `migrate` applies migrations
ledgered in `user_version`, each with its version bump in one immediate transaction, and leaves a `too_new`
database untouched; `transaction` runs synchronous work under BEGIN IMMEDIATE (deferred while writes are
frozen) with savepoints for nested calls; `createWriteGate` freezes writes through `query_only` while
reads continue; `catalogSnapshot` writes a sorted text form of the schema for a snapshot gate. `./testing/database` provides `memoryDatabase`.
