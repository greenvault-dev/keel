# @keel-kit/pg-kit

## 0.1.0

### Minor Changes

- 5469af0: pg-kit now exports its identifier rules from the root, so packages that put app-given names into SQL apply
  the same ones: `checkIdentifier`, `checkUnreserved`, `quoteIdentifier`, `qualifiedName`, `MAX_IDENTIFIER_BYTES`
  and `errorText`. A `maxBytes` outside 1 to 63 is now refused. `./migrate` exports `invalidIndexes(q)`, the
  query behind `failed.invalidIndexes`, which now names every INVALID index schema-qualified
  (`schema.index`, quoted only where needed) whatever the `search_path`.
- f94b114: First release of pg-kit, the Postgres runtime for Node services: `createPool` and `guardPool` that log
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

### Patch Changes

- cda4090: Add npm keywords and describe the published package in the README.
- 5469af0: README: the real-Postgres cases run now, in pg-test's suite.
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
