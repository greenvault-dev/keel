---
"@keel-kit/pg-test": minor
---

First release of pg-test, the real-Postgres harness for Vitest. `createGlobalSetup` provisions Postgres from a local URL or a throwaway container of the pinned image (`POSTGRES_TEST_IMAGE`, PostgreSQL 17.12), refuses a host that is not this machine (`assertLocalHost`), checks server settings and a connection budget, fails at once with the container's log when Postgres refuses to start, ensures roles, reuses a migrated template for as long as its fingerprint holds, and sweeps what interrupted runs left without touching a template another run still uses. `testDatabase` clones the template per pool slot and resets it between files by schema list or prefix, with seed rows and sequence positions restored, tables reached through foreign keys or inheritance included. `barrier` and `locksHeld` help concurrency tests. `./drift` has `catalogSnapshot` (plane schemas folded under one name; partitions, privileges, domain checks and composite types included), `checkCatalog` on guards' snapshot gate, `rlsCoverage` and pg-kit's `invalidIndexes`. `./testing` holds the `DockerRunner` conformance kit and `./testing/docker-runner` its fake.

An interrupted run (SIGINT, SIGTERM) removes its container as the process exits, and the reaper also removes, at any age, a labelled container whose starting process on this machine is gone. `provision.container.label` takes `key=value` as well as a key, and `labels` adds further labels to the container.

The owner of a container is read from file-lock's `systemProbe`, the one owner of "this process and is a pid alive"; `@keel-kit/file-lock` is a new peer.
