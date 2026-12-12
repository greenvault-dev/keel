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
returns, before and after a valid stop.
