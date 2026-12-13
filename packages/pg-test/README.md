# @keel-kit/pg-test

## Purpose

The real-Postgres test harness for Vitest. A global setup provisions Postgres from a given URL or a digest-pinned container, caches a migrated template by fingerprint, clones it per worker, resets between files, sweeps stale clones and refuses hosts that are not local. `./drift` holds the catalog snapshot gate, RLS coverage and the invalid-index check.

## Install

```sh
pnpm add @keel-kit/pg-test
```

Peers: `@keel-kit/pg-kit`, `@keel-kit/proc`, `@keel-kit/base`, `@keel-kit/result`, `@keel-kit/guards`, `@keel-kit/contract-kit`, `pg`, `vitest` and `zod`. Install it as a dev dependency.

Pin exact versions in applications. Available once keel's packages are published.

## API

| Entry | Platform | What it holds |
|---|---|---|
| `@keel-kit/pg-test` | node | DockerRunner, HarnessOptions, HostFailures, assertLocalHost, createGlobalSetup, TestDatabase, testDatabase, barrier, locksHeld |
| `@keel-kit/pg-test/drift` | node | catalogSnapshot, checkCatalog, rlsCoverage, invalidIndexes |

The full surface is in the package's section of the domain design document; it lands here as the package is built.

## Seams

None owned. DockerRunner, `migrate(url)` (the app's production runner) and the fingerprint inputs are passed in.

## Testing

Self-tests run with a fake DockerRunner and a local Postgres: a remote URL is refused, the template is reused or rebuilt by fingerprint, and the sweep drops only prefixed clones. pg-kit's real-engine cases also run here, in `*.db.test.ts` files.

## Lessons

- A database test suite that reaches a remote host can destroy data: the host check runs before anything else.
