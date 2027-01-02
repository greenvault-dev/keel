# @keel-kit/jobs

## 0.1.1

### Patch Changes

- 2bae9f4: Publish the contents of 0.1.0 under a new version. npm does not list 0.1.0 of this package.

## 0.1.0

### Minor Changes

- f94b114: First release of jobs: storage-neutral background work. `dueSlots` computes the due cron slots of stored
  schedules and reports invalid ones instead of throwing; `startTicker` fires slots one pass at a time on
  base's `every` with a liveness beat after each completed pass; `runLeases` claims, renews, settles and
  cleans up leased runs behind the `LeaseStore` seam, whose contract and in-memory fake ship under `./testing`.
  A reap is a lease of its own, renewed while the cleanup runs and recorded with `markCleaned` or
  `scheduleCleanup`, so a reaper that dies leaves the run to be reaped again. A reap whose renewals fail is given
  up at its lease deadline like a claimed run, and `cleanupReaped` gets a context whose `signal` then aborts.
  Malformed options throw result's `InvariantError`, a `callTimeoutMs` not below `leaseMs` included; a negative
  grace period rejects the promise `stop` returns, before and after a valid stop. One claim and one reap are
  in flight at a time, and a late answer is used while its leases, measured from before the call, have more
  than `renewEveryMs` left: below that limit a slow store costs throughput only. Above it, claims and reaps
  become one-run probes on a backoff from `pollMs` to `leaseMs` until an answer comes in time, so at most one
  run per probe goes to cleanup unstarted; the first claim and reap are probes too, so a cold connection
  risks one run. `jobs.store_too_slow` and `jobs.store_in_time` log each change of state once. A settle or cleanup record that
  throws or stays unanswered for `callTimeoutMs` (default `renewEveryMs`) is written again while the run is
  renewed, and any attempt that answers true records it, so a run whose settle took effect but answered late
  is never reported lost. `stop` resolves at most `callTimeoutMs` after its grace period whatever the store
  does, and a renewal unanswered at the next tick no longer silences renewal. Cleanups run beside claiming, at
  most `cleanupConcurrency` at once (default half of `concurrency`), counted by `LeaseRunner.cleaning`. A run
  this runner reaps again after losing its reap, with nothing recorded since, is recorded as a failed cleanup
  call, so the abandon rule applies. The contract adds five cases: a renew never shortens a lease, a settle or
  record on the caller's own lapsed lease writes nothing, and a claim never takes a run due for cleanup.
  Each run's outcome is logged once. Failed settle and record attempts log at warn and lost or unconfirmed
  outcomes at error, `jobs.renew_failed` names the runs at risk, and every reaped run logs `jobs.reaped` at
  info.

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
- Updated dependencies [0279e78]
- Updated dependencies [a221445]
- Updated dependencies [0279e78]
- Updated dependencies [cda4090]
- Updated dependencies [f38e2bf]
- Updated dependencies [5469af0]
- Updated dependencies [5469af0]
  - @keel-kit/base@0.1.0
  - @keel-kit/cron@0.1.0
  - @keel-kit/contract-kit@0.1.0
  - @keel-kit/result@0.1.0
  - @keel-kit/log@0.1.0
