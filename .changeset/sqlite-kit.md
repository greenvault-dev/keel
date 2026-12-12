---
"@keel-kit/sqlite-kit": minor
---

First release of sqlite-kit: node:sqlite for single-process apps. `openDatabase` sets busy_timeout, WAL,
synchronous and foreign_keys; it waits up to the busy timeout for a lock another connection holds during the
switch to WAL and returns `busy` (short-lived) when the lock outlasts it, or `unusable` for a file it cannot
use. `migrate` applies migrations ledgered in `user_version`, each with its version bump in one immediate
transaction, leaves a `too_new` database untouched, and runs a migration marked `foreignKeysOff` (a table
rebuild) with foreign keys off and `foreign_key_check` before its bump; an unflagged migration, SQL or
function, that drops a table another table references ON DELETE CASCADE, SET NULL or SET DEFAULT while foreign
keys are enforced is refused as a bug and rolled back. `transaction` runs synchronous work
under BEGIN IMMEDIATE (deferred while writes are frozen) with savepoints for nested calls; `createWriteGate`
freezes writes through `query_only` while reads continue; `catalogSnapshot` writes a sorted text form of the
schema for a snapshot gate; `sqliteCodeOf` reads the primary result code of an error node:sqlite threw, and of nothing else. Each call's
return type names only the failure kinds it returns. `./testing/database` provides `memoryDatabase`.
