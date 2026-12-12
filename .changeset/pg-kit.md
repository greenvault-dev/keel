---
"@keel-kit/pg-kit": minor
---

First release of pg-kit, the Postgres runtime for Node services: `createPool` and `guardPool` that log
connection errors instead of crashing, `connectWithRetry` on base `retry`, transaction-local RLS settings with
`withSettings` (snapshot and serializable retry), `checkRuntimeRole`, `xactLock` and `lockKeyFor`, the
`Queryable` seam with Drizzle and Kysely adapters in `./orm`, a re-LISTENing listener in `./listen`, a
migration runner under a polled session advisory lock with checksummed ledgers, drift detection and an
INVALID-index report in `./migrate`, schema-per-tenant planes in `./plane`, and `ensureRoles`, `applyGrants`
and a password-free `rolesManifest` in `./roles`.
