# @keel-kit/pg-test

## 0.1.0

### Minor Changes

- 5469af0: First release of pg-test, the real-Postgres harness for Vitest. `createGlobalSetup` provisions Postgres from a local URL or a throwaway container of the pinned image (`POSTGRES_TEST_IMAGE`, PostgreSQL 17.12), refuses a host that is not this machine (`assertLocalHost`; of names only the bare `localhost`, so `localhost.` and `*.localhost` are refused), checks server settings and a connection budget, fails at once with the container's log when Postgres refuses to start, ensures roles, reuses a migrated template for as long as its fingerprint holds, and sweeps what interrupted runs left without touching a template another run still uses. `testDatabase` clones the template per pool slot and resets it on every later call (in `beforeAll` per file, in `beforeEach` per test) by schema list or prefix, with seed rows and sequence positions restored, tables reached through foreign keys or inheritance included. `barrier` and `locksHeld` help concurrency tests. `./drift` has `catalogSnapshot` (plane schemas folded under one name; partitions, privileges, domain checks and composite types included), `checkCatalog` on guards' snapshot gate, `rlsCoverage` and pg-kit's `invalidIndexes`. `./testing` holds the `DockerRunner` conformance kit and `./testing/docker-runner` its fake.
  
  An interrupted run (SIGINT, SIGTERM) removes its container as the process exits, and the reaper also removes, at any age, a labelled container whose starting process on this machine is gone. `provision.container.label` takes `key=value` as well as a key, and `labels` adds further labels to the container.
  
  The owner of a container is read from file-lock's `systemProbe`, the one owner of "this process and is a pid alive"; `@keel-kit/file-lock` is a new peer.
  
  A connection string that is neither a URL with a scheme nor a socket path (`not a url`, a bare host name) is refused as unreadable, with a message that says what form is expected, instead of naming the placeholder host `base` that pg resolves it against.
  
  `@types/pg` is a peer, because the declarations reach pg's types and pg ships none.
- 11ddca3: Add keel-pg-run for local suites that share a pinned Postgres server across worktrees. It hands each command the selected port and admin URL and stops the server after the last holder exits, preserving the container and data.

### Patch Changes

- cda4090: Add npm keywords and describe the published package in the README.
- Updated dependencies [2183668]
- Updated dependencies [f94b114]
- Updated dependencies [5469af0]
- Updated dependencies [0279e78]
- Updated dependencies [5469af0]
- Updated dependencies [f94b114]
- Updated dependencies [a221445]
- Updated dependencies [f94b114]
- Updated dependencies [0279e78]
- Updated dependencies [5469af0]
- Updated dependencies [cda4090]
- Updated dependencies [aeb9c9a]
- Updated dependencies [0279e78]
- Updated dependencies [cda4090]
- Updated dependencies [5469af0]
- Updated dependencies [5469af0]
- Updated dependencies [f94b114]
- Updated dependencies [7567f84]
- Updated dependencies [5469af0]
- Updated dependencies [f38e2bf]
- Updated dependencies [5469af0]
- Updated dependencies [5469af0]
- Updated dependencies [68a0f80]
  - @keel-kit/http-guard@0.1.0
  - @keel-kit/base@0.1.0
  - @keel-kit/file-lock@0.1.0
  - @keel-kit/contract-kit@0.1.0
  - @keel-kit/result@0.1.0
  - @keel-kit/guards@0.1.0
  - @keel-kit/proc@0.1.0
  - @keel-kit/log@0.1.0
  - @keel-kit/pg-kit@0.1.0
