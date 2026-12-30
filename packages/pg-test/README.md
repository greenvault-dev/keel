# @keel-kit/pg-test

## Purpose

The real-Postgres test harness for Vitest. A global setup provisions Postgres from a given local URL or a
throwaway container of a digest-pinned image, builds a migrated template with the app's own production
migration runner and reuses it for as long as its fingerprint holds, clones it once per pool slot, resets the
clone between files, sweeps what interrupted runs left behind, and refuses a host that is not this machine.
`./drift` holds the catalog snapshot gate (plane schemas folded under one name), RLS coverage and the INVALID
index check. pg-kit's own real-engine cases run in this package's suite.

## Install

```sh
pnpm add -D @keel-kit/pg-test @keel-kit/pg-kit @keel-kit/proc @keel-kit/base @keel-kit/result \
  @keel-kit/guards @keel-kit/http-guard @keel-kit/file-lock @keel-kit/log pg @types/pg vitest zod
pnpm add -D @keel-kit/contract-kit   # only for ./testing
```

Pin exact versions in applications; inside keel the `@keel-kit/*` packages, `pg` (8.x), `@types/pg` (8.x),
`vitest` (5.x) and `zod` are caret peers; `@types/pg` because the declarations reach pg's types, which pg
does not ship. Available once keel's packages are published. Node 22.18, or 24.11 and newer (the
floor of guards). Without a URL the harness needs a Docker engine.

| Entry | Platform | Imports |
|---|---|---|
| `@keel-kit/pg-test` | node | `pg`, `@keel-kit/pg-kit` (root, `./roles`), `@keel-kit/proc`, `@keel-kit/base`, `@keel-kit/result`, `@keel-kit/http-guard` (`isLoopbackHost`), `@keel-kit/file-lock` (`systemProbe`), `@keel-kit/log` (`./redact`), `zod`, `vitest` (`inject` on first use) and `vitest/node` (types), `node:crypto`, `node:fs`, `node:path`, `node:url` |
| `@keel-kit/pg-test/drift` | node | `@keel-kit/guards/snapshot`, `@keel-kit/pg-kit` (`./migrate`), `@keel-kit/result`, `node:crypto`, `node:url` |
| `@keel-kit/pg-test/testing` | node | `@keel-kit/contract-kit` (optional peer) |
| `@keel-kit/pg-test/testing/docker-runner` | node | `@keel-kit/proc` |

## Share a local test server

Use `keel-pg-run` when several checkouts can share the same server configuration and roles. The test harness still owns template names, per-run databases and migrations. Give incompatible suites separate pools. Keep destructive cluster resets and incompatible role setup on isolated servers.

```sh
keel-pg-run --pool example --database postgres --image "$POSTGRES_IMAGE" --port-env TEST_PG_PORT --url-env KEEL_PG_TEST_URL -- pnpm exec vitest run
```

Set `POSTGRES_IMAGE` to the project's digest pin, such as the value exported as `POSTGRES_TEST_IMAGE`. Use a lower-case pool name beginning with a letter, up to 48 characters including digits, underscores and hyphens. The database is a simple lower-case identifier. Only the child gets the dynamic loopback port and the admin URL in the two named variables. Keep that URL out of logs. Run an externally configured command directly to preserve its connection settings.

On a local Docker Unix socket the first invocation creates a stopped container, then starts it and waits for TCP readiness. Later callers with the same pool, database and image use the same container. The image's normal data volume stays attached. The private state under the Keel state directory (`pg-run`) contains the container ID, random test password and ownership records. Docker administrators can also inspect that password. Use only trusted test images and synthetic data.

An independent monitor waits for the command, even when its launcher disappears. After a two-second grace period it checks live holders and the container's full ID, label, image and start time under the same lock as startup. The last user stops the owned server. No database or volume is deleted by the runner. A server started manually is left alone. If the monitor itself is lost, the next run of the same pool reconciles dead holders on release. A missing or mismatched container blocks the run. Inspect the saved ID and Docker context before choosing another pool. This is separate from the harness's throwaway containers.

## API

```ts
// @keel-kit/pg-test
const POSTGRES_TEST_IMAGE: string;          // "postgres:17@sha256:97fb5337…" (PostgreSQL 17.12, the official image)
const PG_TEST_URL_ENV = "KEEL_PG_TEST_URL"; // read by a setup file, never by the library

interface DockerRunOptions { env?: Readonly<Record<string, string>> }   // laid over the runner's environment, this call only
interface DockerRunner {                                                   // 127: docker cannot be started
  run(args: readonly string[], o?: DockerRunOptions): Promise<{ code: number; stdout: string; stderr: string }>;
}
const DOCKER_TIMEOUT_MS = 300_000;                                         // one docker call, by default
function dockerRunner(o?: { exec?: Exec; clock?: Clock; timeoutMs?: number }): DockerRunner;

interface HarnessOptions {
  prefix: string;                           // lower-case identifier, at most 32 bytes, not pg_
  provision: { url?: string; container?: { image: string /* name@sha256 */; label: string /* key or key=value */;
    labels?: Readonly<Record<string, string>>; docker?: DockerRunner } };
  allowRemote: boolean;
  roles?: readonly RoleSpec[];              // pg-kit/roles; login roles get a derived password
  grants?: readonly GrantSpec[];            // applied in the template after migrate
  migrate(url: string): Promise<void>;      // the app's production runner, on the template
  fingerprint: readonly URL[];              // files and folders the template is built from
  staleAfterMs: number;                     // a container whose starting process is gone goes at any age
  serverSettings?: Readonly<Record<string, string>>;
  maxConnectionsBudget?: { workers: number; poolMax: number };
  clock?: Clock; random?: Random;
}
const HostFailures: Failures<{ remote_host: { host: string } }>;
type HostFailure = FailureOf<typeof HostFailures>;
function assertLocalHost(url: string, allowRemote: boolean): Result<void, HostFailure>;
interface HarnessContext {                  // provided to the workers as "keelPgTest"
  adminUrl: string; prefix: string; salt: string; template: string; fingerprint: string; poolMax: number;
  roles: { name: string; password: string }[]; seeds: Seeds;
}
function createGlobalSetup(o: HarnessOptions): (project: Pick<TestProject, "provide">) => Promise<() => Promise<void>>;
const DEFAULT_POOL_MAX = 4;

interface TestDatabase { url: string; urlAs(role: string): string;
  pool(o?: { role?: string; max?: number; searchPath?: readonly string[] }): pg.Pool; close(): Promise<void> }
type ResetSchemas = readonly string[] | { prefix: string };
type ResetOption = { schemas: ResetSchemas; reseed: boolean } | "none";
function testDatabase(o: { reset: ResetOption }): Promise<TestDatabase>;
function barrier(parties: number): { arrive(): Promise<void> };
function locksHeld(q: Queryable, o: { database: string; lockKey?: bigint }): Promise<number>;

// @keel-kit/pg-test/drift
type SnapshotSchemas = readonly string[] | { prefix: string; as: string };
function catalogSnapshot(q: Queryable, o: { schemas: SnapshotSchemas; normalize?(line: string): string }): Promise<string>;
function checkCatalog(q: Queryable, o: { schemas: SnapshotSchemas; file: URL; normalize?(line: string): string }):
  Promise<Result<{ written: boolean }, SnapshotFailure>>;
function rlsCoverage(q: Queryable, o: { schemas: readonly string[]; exempt: readonly string[] }):
  Promise<{ missing: string[]; staleExemptions: string[] }>;
export { invalidIndexes } from "@keel-kit/pg-kit/migrate";

// @keel-kit/pg-test/testing
interface DockerRunnerSubject { runner: DockerRunner; withoutDocker: DockerRunner }
const dockerRunnerContract: Contract<DockerRunnerSubject>;
function describeDockerRunnerConformance(make: () => DockerRunnerSubject | Promise<DockerRunnerSubject>,
  api: TestApi, o?: RunOptions): void;
const DOCKER_RUNNER_CONTRACT_SCRIPT: string;   // a sh script answering the contract as `docker`
const DOCKER_RUNNER_CONTRACT_FIXTURES: Readonly<Record<string, DockerReplySource>>;

// @keel-kit/pg-test/testing/docker-runner
interface DockerReply { code?: number; stdout?: string; stderr?: string }
interface DockerCall { args: readonly string[]; env: Readonly<Record<string, string>> }
type DockerReplySource = DockerReply | ((call: DockerCall) => DockerReply);
type FakeDockerRunner = DockerRunner & { calls: readonly DockerCall[]; set(subcommand: string, reply: DockerReplySource): void };
function fakeDockerRunner(replies?: Readonly<Record<string, DockerReplySource>>): FakeDockerRunner;   // unscripted: 127
```

`Seeds` (the template's seed rows and sequence positions) is internal to the harness; it is part of
`HarnessContext` only so the workers can reset with it.

A Vitest project per database package, with a globalSetup file that has a named `setup` export:

```ts
// vitest.config.ts: test.projects
{ extends: true,
  test: { name: "db", include: ["test/**/*.db.test.ts"], globalSetup: ["test/global-setup.ts"], testTimeout: 10_000 } }

// test/global-setup.ts
const url = process.env[PG_TEST_URL_ENV];
export const setup = createGlobalSetup({
  prefix: "myapp_test",
  provision: { ...(url ? { url } : {}), container: { image: POSTGRES_TEST_IMAGE, label: "myapp-pg-test" } },
  allowRemote: false,
  roles, grants,
  migrate: (url) => runMyMigrations(url),
  fingerprint: [new URL("../migrations/", import.meta.url)],
  staleAfterMs: 6 * 60 * 60 * 1000,
  maxConnectionsBudget: { workers: 8, poolMax: 4 },
});

// test/orders.db.test.ts: one reset per file; the tests share the clone and see each other's writes
let db: TestDatabase;
beforeAll(async () => { db = await testDatabase({ reset: { schemas: { prefix: "tenant_" }, reseed: true } }); });
afterAll(() => db.close());

// test/payments.db.test.ts: one reset per test; each test starts from the template
let db: TestDatabase;
beforeEach(async () => { db = await testDatabase({ reset: { schemas: ["app"], reseed: true } }); });
afterEach(() => db.close());
```

The reset runs on each call of `testDatabase`, never between tests on its own: where the call sits decides
whether a file or a test is the unit of isolation. A reset costs about 10 ms for a small template.

### Setup, in order

1. The options are checked when the setup is created; a bad prefix, label, image without a digest, setting
   name or budget is an `InvariantError`.
2. The server: `provision.url` when given and not empty, refused unless `assertLocalHost` passes or
   `allowRemote` is set; otherwise a container. Containers carrying the label that were started longer ago
   than `staleAfterMs`, or whose owner label names a process on this machine that no longer runs, are
   removed first. The label is a key (`myapp-pg-test`) or `key=value` (`ci-pg=myapp`) and names one
   project's containers: the reaper removes any container that carries exactly it, so two projects never
   share one. `labels` adds further labels that the harness never reads, and a label other projects carry
   too (one a CI policy requires on every container, say) belongs there, never in `label`, or one project's
   reaper removes another's running container:
   `container: { image: POSTGRES_TEST_IMAGE, label: "myapp-pg-test", labels: { "ci-required": "1" } }`.
   The container runs `docker run -d`
   with the label, its start time (`<key>.started`), its owner (`<key>.owner`: a digest of the host name and
   the pid of the process that ran setup) and the extra labels, a random password, port 5432 on `127.0.0.1` at a port Docker picks, tmpfs over every volume the image declares
   (so no volume is ever left behind), and each server setting as `-c`: `fsync=off`,
   `full_page_writes=off`, `max_connections` sized to the budget, then `serverSettings`, which win. The
   password reaches docker through its environment (`-e POSTGRES_PASSWORD` with no value), so it is not in
   the process list; `docker inspect` shows it for as long as the container lives, which is one run on
   loopback.
3. The admin connection, through pg-kit's `connectWithRetry`: a container gets about 50 s in rounds of
   connects, and between rounds the harness looks at it; one that exited (Postgres refused a setting, say)
   fails setup at once with the last lines of its log, which is why it runs without `--rm`. A URL gets four
   tries. No answer fails setup with the URL reduced to scheme, host and path (log's `redactUrl`); it never
   skips.
4. The settings are read back with pg-kit's `currentSetting` (`serverSettings` on a given server, every
   setting passed on a container) and any difference fails setup; give values as `SHOW` prints them (a
   running server is not restarted). With a budget, `workers × poolMax + 5` must fit in `max_connections`
   minus the reserved slots.
5. `ensureRoles`. Each login role gets a password derived from the admin URL, the prefix and the role
   (HMAC-SHA-256), so runs against one server agree and the password is unknowable without the admin's.
6. The template `<prefix>_t_<16 hex>` under an advisory lock: reused when its comment says `state=ready` with
   the same SHA-256 fingerprint, otherwise dropped, created, marked `building`, migrated by `migrate`, given
   `grants`, and marked `ready`. The fingerprint covers every input file (folders recursively, by relative
   path and contents, not by where they sit) and the role and grant specs. Its seed rows and sequence
   positions are read for the resets.
7. The run takes a shared advisory lock on its template (in the maintenance database) and holds it on the
   admin connection until teardown.
8. The sweep drops, without force, databases of this prefix that another run left: clones whose name says
   they are older than `staleAfterMs`, templates whose comment says they were last used before that. Names
   are compared with `starts_with`, never `LIKE`, and parsed in full; the live template, this run's clones,
   a database with sessions, a template another run still holds, and any foreign name are left alone.
9. The context reaches the workers through `provide` (`keelPgTest`).

The teardown drops this run's clones (with force), refreshes the template's `used` mark, releases the
template and removes the container it started; each step runs even when one before it failed. Vitest skips
the teardown when the run is interrupted (SIGINT, SIGTERM): it calls `process.exit()`, so the container is
removed from the process's `exit` event instead, from the moment it starts, setup included. A process killed
outright (SIGKILL) leaves its container to the next run, whose reaper finds its owner gone.

### Workers

`testDatabase` clones the template into `<prefix>_c_<run>_w<VITEST_POOL_ID>` the first time a pool slot asks
(retrying for 10 s while another session holds the template), and resets it on every later call, so each file
starts from the template's state. `{ prefix }` resets every schema starting with the prefix and drops those
the template did not have; a list resets exactly those schemas. A reset empties every table of those schemas
and every table the truncate reaches outside them (one holding a foreign key into an emptied table, or
inheriting from one), so those return to the template's state as well: the seed rows go back when `reseed` is
set (with triggers and foreign-key checks off, as a superuser), sequences of the schemas and of the emptied
tables are rewound to their template positions, and populated materialized views of the schemas involved
are refreshed, all in one transaction. Seed rows are read with `ONLY`, so an inheritance tree gets each row
back once. Without `reseed` the emptied tables stay empty, a migration ledger included. `pool()` is pg-kit's `createPool` on the
clone, `max` defaulting to the budget's `poolMax` or `DEFAULT_POOL_MAX`; `urlAs` covers the login roles of
the options. Role and clone URLs put the user, password and database where pg reads them, whatever the
admin URL's form: userinfo and path over TCP, `?user=` and `?password=` without a host (a socket in
`?host=`), `?db=` on a `socket:` URL; query parameters that would override them are removed.

`barrier(n)` resolves every `arrive()` once the n-th caller has arrived; start concurrent callers with it,
before their first statement, instead of sleeping. Each party that holds a connection while it waits needs
its own: a pool holds `poolMax` connections (`DEFAULT_POOL_MAX`, 4, without a budget), so with more parties
than that the last ones wait for a connection the others never release, the test hangs, and later tests in
the file time out connecting. Give such a test `db.pool({ max: n })`, and count it in the budget's `poolMax`. `locksHeld` counts granted advisory locks in one database
(`pg_locks` is server-wide), and with `lockKey` only that bigint key (classid = high 32 bits, objid = low 32,
objsubid 1).

### `./drift`

`catalogSnapshot` writes one `# schema <name>` section per schema: `<kind> <relation>` lines (with `rls` and
`force-rls`), and under each its columns, constraints, indexes, triggers, policies, view definition,
partition key, partition bound or parent, and the privileges granted on it and on its columns; then the
schema's privileges, functions (with a digest of the body), and enum, domain (with its checks), range and
composite types. A privilege an owner holds on its own object is left out: it follows from ownership, and
owner names differ between servers. Lines are sorted by code point and
whitespace runs collapse. With `{ prefix, as }`, every schema starting with the prefix is written as `as`, its
name replaced wherever the catalog spells it, and their lines merged: one plane and fifty give the same text,
and a plane that differs adds lines. `checkCatalog` hands it to guards' `compareSnapshot` with
`snapshotFlags(process.env)`: `KEEL_SNAPSHOT_UPDATE=1` writes the file, and CI refuses any write.

`rlsCoverage` lists plain and partitioned tables (not partitions) without row-level security that are not
exempt, as `schema.table`, and the exemptions that name a table with RLS now or no table at all.
`invalidIndexes` is pg-kit's.

## Seams

`DockerRunner` is owned here. The default runs `docker` through proc's `boundedExec` with this process's
environment. `run` must start the command before it returns, in a process that outlives this one (the
default's runs in its own session): the container is removed from the process's `exit` event, where nothing
awaited runs. A runner that wraps the default, to add arguments say, keeps that by calling it directly. `./testing` holds its kit: `describeDockerRunnerConformance(make, api)` runs the named cases
(output passed through unchanged, one argument each, the per-call environment, 127 for a missing docker)
against any runner. A fake answers the cases from `DOCKER_RUNNER_CONTRACT_FIXTURES`; a real runner runs
them against `DOCKER_RUNNER_CONTRACT_SCRIPT` installed as `docker` on its PATH, so no Docker engine is
needed. `./testing/docker-runner` holds `fakeDockerRunner`, which answers by subcommand and records each
call with its environment.

Passed in as well: `migrate(url)` (the app's production runner), the fingerprint inputs, and an optional
`clock` and `random`. Setup files read `KEEL_PG_TEST_URL` and pass it as `provision.url`.

## Testing

Unit tests need no server: `test/host.test.ts` (local hosts, socket paths, the PGHOST fallback and hostile
URLs such as `127.0.0.1.evil.example.com`, `*.localhost`, `localhost.`, `?host=` and `user@` tricks, and strings that are not URLs, refused without naming a host), `test/server.test.ts`
(role and clone URLs as pg reads them, for every admin URL form), `test/names.test.ts` (names, marks and the
sweep's choice), `test/docker.test.ts` (the fake DockerRunner: run arguments and labels, the password only
in the environment, pull, the exit report, removal on the process's exit until `stop`, the reaper by age and
by a gone owner, a missing docker), `test/fingerprint.test.ts` (linked files
and folders included), `test/sync.test.ts` (barrier, lock tags, budget) and `test/setup.test.ts` (option
checks, a remote URL refused before connecting, a missing server failing setup on a fake clock with no
credential in the message, `serverSettings` winning on a container, a container that exits failing at once
with its log, the container removed, also by the process's exit during setup, every teardown step run). `test/docker-runner.contract.test.ts` runs the
DockerRunner kit against the fake and against `dockerRunner()` with the kit's script on PATH.

`*.db.test.ts` run in the `pg-test` Vitest project against the container or `KEEL_PG_TEST_URL`:

- `harness.db.test.ts`: the clone and its seed rows, a login role with the template's grants, slot reuse
  resetting plane schemas by prefix and reseeding (a materialized view refreshed), a listed reset with and
  without reseed, a table outside the targets reached through a foreign key, an inheritance tree;
- `per-test.db.test.ts`: `testDatabase` in `beforeEach`, each test back at the template's rows and sequence;
- `harness-setup.db.test.ts`: the template reused or rebuilt by fingerprint and by its `building` or `ready`
  mark, the sweep dropping only stale names of its prefix and skipping one with a session, a template another
  run holds never swept, the teardown, and settings and budget failing setup;
- `drift.db.test.ts`: the snapshot's lines for every object kind, a change of each kind the gate watches
  (function body, domain check, composite type, table, column and schema privileges, partition bound), the
  folded snapshot stable across one or three planes, the gate (missing, written, clean, drift, refused in CI),
  RLS coverage with partitions judged by their parent;
- `sync.db.test.ts`: `locksHeld` per database, by key and in all;
- pg-kit's real-engine cases: `pg-kit-scope` (settings without leaks, snapshot, serializable retry at a
  barrier, searchPath, pools surviving `pg_terminate_backend`), `pg-kit-roles` (every role problem, idempotent
  `ensureRoles`, `applyGrants` with default privileges, a 63-byte identifier, `errorText` of 42501),
  `pg-kit-migrate` (two runners at a barrier with `CREATE INDEX CONCURRENTLY`, lock wait, `lock_timeout`,
  `statement_timeout`, the INVALID index report, drift, `callbackApplier` on a given client including a
  migrator that throws), `pg-kit-plane` (ten concurrent `openPlane` on a clock twenty times faster, truncated names, the CREATE SCHEMA race,
  INVALID indexes named with their schema, a mixed-case schema quoted) and `pg-kit-listen-orm` (re-LISTEN after
  a backend kill, Drizzle and Kysely rolling back).

## Lessons

- A database test suite that reaches a remote host can destroy data: the host check runs before anything
  else, and it reads the host the way pg will (`?host=`, an empty host falling back to PGHOST), so the guard
  and the connection cannot disagree. Loopback is http-guard's `isLoopbackHost` with `subdomains: false`: a name
  other than the bare `localhost` is refused, `localhost.` with its trailing dot included, because pg hands
  names to the system resolver and a fully qualified name can be answered by DNS.
- pg lets `?user=` and `?password=` win over the userinfo, and a URL without a host can carry no userinfo:
  a role URL built by setting the userinfo alone connected as the admin, and RLS tests passed as superuser.
- `TRUNCATE ... CASCADE` empties tables in other schemas that hold a foreign key into the truncated ones, and
  a truncate without `ONLY` empties child tables; a reset that restored only its own schemas lost their rows.
- A container started with `--rm` takes its log with it when Postgres refuses a setting, and setup then waits
  out the whole budget with only "connection refused" to show.
- Vitest answers SIGINT and SIGTERM with `process.exit()` and never runs a globalSetup's teardown, so a
  container removed only there outlived every interrupted run, and a reaper by age alone left it running for
  hours. The `exit` event and the owner label cover both.
- Timers in a globalSetup must keep the process alive. With unref'd timers, Vitest's main process ran out of
  work while setup waited for the container and exited 0 with no tests run.
- Vitest loads a globalSetup file in its own `__vitest__` environment, not in `ssr`, so a workspace source
  condition set only in `ssr.resolve.conditions` does not reach it; set it under
  `environments.__vitest__.resolve.conditions` too.
- A template rebuilt on every run costs every run; one cached by fingerprint across runs costs only a changed
  migration. Marking it `building` at creation gives an interrupted build an age the sweep can read.
- `TRUNCATE ... RESTART IDENTITY` rewinds an identity to 1 while the restored seed rows keep their ids, so
  the next insert collides. The reset restores each sequence's template position instead.
- `CREATE DATABASE ... TEMPLATE` fails with 55006 while anyone is connected to the template, so nothing keeps
  a connection to it, and a clone waits out a short read by another run.
- `synchronous_commit=off` looks like the other durability switches but changes what the planner sees
  (VACUUM cannot mark fresh pages all-visible); the container turns off only `fsync` and `full_page_writes`.
- Measured on a development machine (PostgreSQL 17.12 in the pinned container, tmpfs, fsync off): container
  start to first query 0.86 to 1.2 s; a clone 8 to 12 ms for a small template and 12 to 15 ms for 50 tables
  of 100 rows; a reset with reseed 9 to 12 ms and 69 to 80 ms respectively.
