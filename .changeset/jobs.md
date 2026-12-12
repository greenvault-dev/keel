---
"@keel-kit/jobs": minor
---

First release of jobs: storage-neutral background work. `dueSlots` computes the due cron slots of stored
schedules and reports invalid ones instead of throwing; `startTicker` fires slots one pass at a time on
base's `every` with a liveness beat after each completed pass; `runLeases` claims, renews, settles and
cleans up leased runs behind the `LeaseStore` seam, whose contract and in-memory fake ship under `./testing`.
Malformed options throw result's `InvariantError`.
