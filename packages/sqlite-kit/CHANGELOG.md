# @keel-kit/sqlite-kit

## 0.1.0

### Minor Changes

- f94b114: First release of sqlite-kit: node:sqlite for single-process apps. `openDatabase` sets busy_timeout, WAL,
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

### Patch Changes

- cda4090: Add npm keywords and describe the published package in the README.
- 5469af0: base: the root adds `stableStringify` (JSON.stringify with keys sorted at every depth), `encodeBase64url` and
  `decodeBase64url`, `escapeAttribute`, and the neutral name rules `isPlainName` and `isSafeRelativePath`; `./tar`
  refuses member paths by the same rule. `ensurePrivateDir` refuses a symbolic link or a directory another user
  owns as `not_owned` and never changes it, so it is safe in a shared folder such as `/tmp`.
  
  copy: `isLabel(value)`, a runtime shape check of a Label. event-log: the rules every store shares are exported
  (`takePage`, `checkPageLimits`, `checkProducer`, `isDuplicateBatch`) along with `checkWriteBody`, the body check
  of `planWrites` on its own. file-store: `createFileAtomicSync` creates a file only when none is there, whole or
  not at all, and compares document values through base's `stableStringify`. drive checks artifact names with
  base's `isPlainName`, with the same rule as before. jobs checks its backoff policies with base's
  `checkBackoffPolicy`. sqlite-kit reads node:sqlite's error code with base's `errorCode`.
- Updated dependencies [f94b114]
- Updated dependencies [5469af0]
- Updated dependencies [0279e78]
- Updated dependencies [a221445]
- Updated dependencies [0279e78]
- Updated dependencies [cda4090]
- Updated dependencies [f38e2bf]
- Updated dependencies [5469af0]
- Updated dependencies [5469af0]
  - @keel-kit/base@0.1.0
  - @keel-kit/result@0.1.0
  - @keel-kit/log@0.1.0
