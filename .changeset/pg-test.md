---
"@keel-kit/pg-test": minor
---

First release of pg-test, the real-Postgres harness for Vitest. `createGlobalSetup` provisions Postgres from a local URL or a throwaway container of the pinned image (`POSTGRES_TEST_IMAGE`, PostgreSQL 17.12), refuses a host that is not this machine (`assertLocalHost`; of names only the bare `localhost`, so `localhost.` and `*.localhost` are refused), checks server settings and a connection budget, fails at once with the container's log when Postgres refuses to start, ensures roles, reuses a migrated template for as long as its fingerprint holds, and sweeps what interrupted runs left without touching a template another run still uses. `testDatabase` clones the template per pool slot and resets it on every later call (in `beforeAll` per file, in `beforeEach` per test) by schema list or prefix, with seed rows and sequence positions restored, tables reached through foreign keys or inheritance included. `barrier` and `locksHeld` help concurrency tests. `./drift` has `catalogSnapshot` (plane schemas folded under one name; partitions, privileges, domain checks and composite types included), `checkCatalog` on guards' snapshot gate, `rlsCoverage` and pg-kit's `invalidIndexes`. `./testing` holds the `DockerRunner` conformance kit and `./testing/docker-runner` its fake.

An interrupted run (SIGINT, SIGTERM) removes its container as the process exits, and the reaper also removes, at any age, a labelled container whose starting process on this machine is gone. `provision.container.label` takes `key=value` as well as a key, and `labels` adds further labels to the container.

The owner of a container is read from file-lock's `systemProbe`, the one owner of "this process and is a pid alive"; `@keel-kit/file-lock` is a new peer.

A connection string that is neither a URL with a scheme nor a socket path (`not a url`, a bare host name) is refused as unreadable, with a message that says what form is expected, instead of naming the placeholder host `base` that pg resolves it against.

`@types/pg` is a peer, because the declarations reach pg's types and pg ships none.
