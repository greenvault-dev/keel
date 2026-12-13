---
"@keel-kit/event-log-postgres": minor
---

First release of event-log-postgres: event-log's store on Postgres (`pgLogStore`, every call in the app's row-level-security transaction), `writeInTx` landing a batch inside the caller's transaction, `logMigration` for the head, entries and producers tables with optional forced RLS and every name quoted, `pgWakeups` on a shared pg-kit Listener, `pruneAll` and `readHead`. Scopes, keys, producer ids, bodies and numbers that Postgres cannot store or bind are refused with InvariantError before any SQL runs. It passes event-log's reader, store and hub contracts on a real database. The checks on scopes, keys, producer ids, bodies and bounds are event-log's shared store rules, imported rather than kept as a copy, and every store method reports a refusal as a rejected promise.
