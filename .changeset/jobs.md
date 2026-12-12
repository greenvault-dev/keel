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
Malformed options throw result's `InvariantError`; a negative grace period rejects the promise `stop`
returns, before and after a valid stop. Every store call is bounded by `callTimeoutMs` (default
`renewEveryMs`), so `stop` resolves at most that long after its grace period whatever the store does, and a
renewal unanswered at the next tick counts as failed instead of silencing renewal. Cleanups run beside
claiming, at most `cleanupConcurrency` at once (default half of `concurrency`), counted by
`LeaseRunner.cleaning`. A run this runner reaps again soon after losing its reap is recorded as a failed
cleanup call, so the abandon rule applies. The contract adds four cases: a renew never shortens a lease, and
a settle or record on the caller's own lapsed lease writes nothing.
