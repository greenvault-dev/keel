# @keel-kit/event-log-postgres

## Purpose

event-log's store and wakeups on Postgres. Writes can join the caller's transaction through `writeInTx`, reads run inside the app's row-level-security scope, and wakeups travel over LISTEN and NOTIFY. It passes event-log's reader, store and hub contracts against a real database.

## Install

```sh
pnpm add @keel-kit/event-log-postgres
```

Peers: `@keel-kit/event-log`, `@keel-kit/pg-kit`, `@keel-kit/base`, `@keel-kit/result`, `@keel-kit/log` and `pg`.

Pin exact versions in applications. Available once keel's packages are published.

## API

| Entry | Platform | What it holds |
|---|---|---|
| `@keel-kit/event-log-postgres` | node | PgLogNames, logMigration, writeInTx, pgLogStore, pgWakeups, pruneAll, readHead |

The full surface is in the package's section of the domain design document; it lands here as the package is built.

## Seams

None owned. runInScope (the app's RLS transaction), PgLogNames, the Listener, StoreConfig and `logger?` are passed in.

## Testing

event-log's reader, store and hub contracts run with vitestApi against pg-test clones, in `*.db.test.ts` files, plus Postgres-only cases.

## Lessons

- Timestamps come from the injected clock, never from the database's `now()`, so every store agrees with the contract.
