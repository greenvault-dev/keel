---
"@keel-kit/jobs": minor
---

First release of jobs: storage-neutral background work. `dueSlots` computes the due cron slots of stored
schedules and reports invalid ones instead of throwing; `startTicker` fires slots one pass at a time on
base's `every` with a liveness beat after each completed pass; `runLeases` claims, renews, settles and
cleans up leased runs behind the `LeaseStore` seam, whose contract and in-memory fake ship under `./testing`.
A reap is a lease of its own, renewed while the cleanup runs and recorded with `markCleaned` or
`scheduleCleanup`, so a reaper that dies leaves the run to be reaped again. A reap whose renewals fail is given
up at its lease deadline like a claimed run, and `cleanupReaped` gets a context whose `signal` then aborts.
Malformed options throw result's `InvariantError`, a `callTimeoutMs` not below `leaseMs` included; a negative
grace period rejects the promise `stop` returns, before and after a valid stop. A slow store costs
throughput, not work: one claim and one reap are in flight at a time, and a late answer is used while its
leases, measured from before the call, have more than `renewEveryMs` left. A settle or cleanup record that
throws or stays unanswered for `callTimeoutMs` (default `renewEveryMs`) is written again while the run is
renewed, and any attempt that answers true records it, so a run whose settle took effect but answered late
is never reported lost. `stop` resolves at most `callTimeoutMs` after its grace period whatever the store
does, and a renewal unanswered at the next tick no longer silences renewal. Cleanups run beside claiming, at
most `cleanupConcurrency` at once (default half of `concurrency`), counted by `LeaseRunner.cleaning`. A run
this runner reaps again after losing its reap, with nothing recorded since, is recorded as a failed cleanup
call, so the abandon rule applies. The contract adds five cases: a renew never shortens a lease, a settle or
record on the caller's own lapsed lease writes nothing, and a claim never takes a run due for cleanup.
