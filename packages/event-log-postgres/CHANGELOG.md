# @keel-kit/event-log-postgres

## 0.1.0

### Minor Changes

- 5469af0: First release of event-log-postgres: event-log's store on Postgres (`pgLogStore`, every call in the app's row-level-security transaction), `writeInTx` landing a batch inside the caller's transaction, `logMigration` for the head, entries and producers tables with optional forced RLS and every name quoted, `pgWakeups` on a shared pg-kit Listener, `pruneAll` and `readHead`. Scopes, keys, producer ids, bodies and numbers that Postgres cannot store or bind are refused with InvariantError before any SQL runs. It passes event-log's reader, store and hub contracts on a real database. The checks on scopes, keys, producer ids, bodies and bounds are event-log's shared store rules, imported rather than kept as a copy, and every store method reports a refusal as a rejected promise. The epoch of a scope's first write is derived from the cluster's system identifier and the database's oid as well as the heads table, so a cursor kept across a new cluster or a copied database reads as a reset instead of resuming in the new seq space. `pgLogStore` takes an optional `rls: { setting }` and then refuses, with InvariantError, a call whose transaction sets another scope or none; a write that a row-level-security policy refuses throws InvariantError with the database error as its cause. `pruneAll` refuses, with InvariantError, a role that row-level security holds on any of the log's tables, instead of pruning nothing.
  
  `@types/pg` is a peer, because the declarations reach pg's types and pg ships none.

### Patch Changes

- 2183668: Report a denied entry or producer insert as an InvariantError with the original database error as its cause, just like a denied head insert.
- cda4090: Add npm keywords and describe the published package in the README.
- Updated dependencies [f94b114]
- Updated dependencies [5469af0]
- Updated dependencies [0279e78]
- Updated dependencies [3ca28cd]
- Updated dependencies [5469af0]
- Updated dependencies [f94b114]
- Updated dependencies [2183668]
- Updated dependencies [a221445]
- Updated dependencies [0279e78]
- Updated dependencies [cda4090]
- Updated dependencies [5469af0]
- Updated dependencies [5469af0]
- Updated dependencies [f94b114]
- Updated dependencies [f38e2bf]
- Updated dependencies [5469af0]
- Updated dependencies [384e86d]
- Updated dependencies [5469af0]
  - @keel-kit/base@0.1.0
  - @keel-kit/event-log@0.1.0
  - @keel-kit/result@0.1.0
  - @keel-kit/log@0.1.0
  - @keel-kit/pg-kit@0.1.0
