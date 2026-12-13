---
"@keel-kit/pg-kit": minor
---

First release of pg-kit, the Postgres runtime for Node services: `createPool` and `guardPool` that log
connection errors instead of crashing, `connectWithRetry` on base `retry`, transaction-local RLS settings with
`withSettings` (snapshot and serializable retry), `checkRuntimeRole`, `xactLock` and `lockKeyFor`, the
`Queryable` seam with Drizzle and Kysely adapters in `./orm`, whose declarations import neither ORM, a re-LISTENing listener in `./listen`, a
migration runner under a polled session advisory lock with checksummed ledgers, drift detection, an
INVALID-index report and the ids a failed run applied before its failure in `./migrate`, schema-per-tenant planes in `./plane`, and `ensureRoles`, `applyGrants`
and a password-free `rolesManifest` in `./roles`.

`withSettings`'s serializable retry pauses before each run again, under base's `backoffDelay` with the
clock and random it is given (`serializable: { retries, backoff?, clock, random }`, default
`SERIALIZABLE_BACKOFF`), so a retry does not meet the same conflict while the winning commit is still
being flushed.

While the database is unreachable, the listener logs `pg.listen.connect_failed` at warn only on an outage's
1st, 2nd, 4th, 8th and so on failed connect, with `failures`, and the rest at debug, so a short backoff does
not flood the log; `pg.listen.connected` reports `afterFailures`.

`withTransaction` runs the same transaction as `withSettings` (snapshot, serializable retry, rollback and
connection handling) without settings, for tables without row-level security; `withSettings` still refuses
an empty settings map.

`@types/pg` is a peer, because pg-kit's declarations import pg's types and pg ships none.
