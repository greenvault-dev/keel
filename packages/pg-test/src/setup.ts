// The Vitest globalSetup: one Postgres per run (a given local URL, else a throwaway container), one migrated
// template per fingerprint, reused across runs, and the stale sweep. What the workers need reaches them
// through Vitest's provide/inject.
import { createHmac } from "node:crypto";
import {
  type BackoffPolicy,
  type Clock,
  errorCode,
  type Random,
  systemClock,
  systemRandom,
} from "@keel-kit/base";
import { redactUrl } from "@keel-kit/log/redact";
import {
  connectWithRetry,
  errorText,
  lockKeyFor,
  type Queryable,
  quoteIdentifier,
} from "@keel-kit/pg-kit";
import { applyGrants, ensureRoles, type GrantSpec, type RoleSpec } from "@keel-kit/pg-kit/roles";
import { InvariantError } from "@keel-kit/result";
import type { Client } from "pg";
import type { TestProject } from "vitest/node";
import {
  CONTAINER_SETTINGS,
  checkExtraLabels,
  checkImage,
  checkLabel,
  checkSettingName,
  type DockerRunner,
  dockerRunner,
  reapContainers,
  type StartedContainer,
  startContainer,
  systemOwner,
} from "./docker.ts";
import { fingerprintOf } from "./fingerprint.ts";
import { assertLocalHost } from "./host.ts";
import {
  checkPrefix,
  formatMark,
  newSalt,
  parseDatabaseName,
  parseMark,
  runPrefix,
  staleDatabases,
  templateName,
} from "./names.ts";
import { captureSeeds, type Seeds } from "./reset.ts";
import {
  budgetProblem,
  connectionLimits,
  connectionsNeeded,
  createDatabase,
  databaseUrl,
  dropDatabase,
  hasSessions,
  listDatabases,
  maxConnectionsFor,
  settingMismatches,
  withClient,
} from "./server.ts";

export interface HarnessOptions {
  /** Starts every database name the harness creates: a lower-case identifier of at most 32 bytes. */
  prefix: string;
  /**
   * Where Postgres comes from. A `url` wins over the container; keel's own setup passes the
   * KEEL_PG_TEST_URL environment variable here. The URL must reach an admin role (superuser) of a server
   * the tests may change: they create roles and databases on it.
   *
   * A container carries `label` (a key, or `key=value`), which names this project's containers: the reaper
   * removes containers with exactly this label once they are stale or the process that started them is
   * gone, so it must be this project's own. `labels` are put on the container as well and never read: a
   * label other projects carry too (one every container must have, say) goes there, never in `label`,
   * or one project's reaper removes another's running container.
   */
  provision: {
    url?: string;
    container?: {
      image: string /* name@sha256 */;
      label: string;
      labels?: Readonly<Record<string, string>>;
      docker?: DockerRunner;
    };
  };
  /** Allows a URL whose host is not this machine. */
  allowRemote: boolean;
  /** Created or brought in line on every run (cluster-wide); login roles get a password the harness derives. */
  roles?: readonly RoleSpec[];
  /** Applied in the template after `migrate`. */
  grants?: readonly GrantSpec[];
  /** The app's production migration runner, given the template's admin URL. It must close what it opens. */
  migrate(url: string): Promise<void>;
  /** Files and folders the template is built from; any change builds a new template. */
  fingerprint: readonly URL[];
  /**
   * How old another run's leftovers (databases, containers) must be before they are removed. A container
   * whose starting process is gone from this host is removed at any age.
   */
  staleAfterMs: number;
  /** Passed as -c to a started container; checked against a given server, where a mismatch fails setup. */
  serverSettings?: Readonly<Record<string, string>>;
  /** Fails setup unless the server allows workers x poolMax connections plus the harness's own. */
  maxConnectionsBudget?: { workers: number; poolMax: number };
  /** Default: the system clock. */
  clock?: Clock;
  /** Default: the system random source. */
  random?: Random;
}

/** What the setup hands every worker, under PROVIDE_KEY. */
export interface HarnessContext {
  adminUrl: string;
  prefix: string;
  salt: string;
  template: string;
  /** The template's full SHA-256 fingerprint, as its mark carries it. */
  fingerprint: string;
  /** The default size of a TestDatabase pool. */
  poolMax: number;
  /** Login roles and the passwords the harness gave them. */
  roles: { name: string; password: string }[];
  seeds: Seeds;
}

export const PROVIDE_KEY = "keelPgTest";

declare module "vitest" {
  export interface ProvidedContext {
    keelPgTest: HarnessContext;
  }
}

/** The pool size a TestDatabase pool gets when neither the call nor the budget names one. */
export const DEFAULT_POOL_MAX = 4;

/**
 * How a harness-started server is waited for: rounds of connects, with a look at the container between
 * rounds, so one that exits (a setting Postgres refuses) fails setup at once with its log. About 50 s in
 * all. An estimate.
 */
const READY_ROUND: BackoffPolicy = { baseMs: 50, maxMs: 250, jitter: "none", maxAttempts: 8 };
const READY_ROUNDS = 36;
/** A given URL is tried a few times only: a missing server fails setup promptly. */
const URL_BACKOFF: BackoffPolicy = { baseMs: 100, maxMs: 500, jitter: "none", maxAttempts: 4 };
const CONNECT_TIMEOUT_MS = 5000;

/**
 * A password for a login role, derived from the admin URL, the prefix and the role: stable across runs
 * against one server, so concurrent runs agree on it, and unknowable without the admin credentials.
 */
export function rolePassword(adminUrl: string, prefix: string, role: string): string {
  return createHmac("sha256", adminUrl).update(`${prefix}\0${role}`).digest("base64url");
}

function checkOptions(o: HarnessOptions): void {
  checkPrefix(o.prefix);
  if (!(Number.isSafeInteger(o.staleAfterMs) && o.staleAfterMs > 0)) {
    throw new InvariantError("staleAfterMs is a whole number of milliseconds above 0");
  }
  if (o.fingerprint.length === 0) throw new InvariantError("fingerprint names at least one input");
  if (o.provision.url === undefined && o.provision.container === undefined) {
    throw new InvariantError("provision names a url or a container");
  }
  if (o.provision.container !== undefined) {
    checkImage(o.provision.container.image);
    checkLabel(o.provision.container.label);
    checkExtraLabels(o.provision.container.label, o.provision.container.labels ?? {});
  }
  for (const name of Object.keys(o.serverSettings ?? {})) checkSettingName(name);
  if (o.maxConnectionsBudget !== undefined) connectionsNeeded(o.maxConnectionsBudget);
}

/** The parts of the options that shape the template, for its fingerprint. Passwords never enter it. */
function templateInputs(o: HarnessOptions): unknown {
  return {
    roles: (o.roles ?? []).map((r) => ({
      name: r.name,
      login: r.login,
      bypassRls: r.bypassRls ?? false,
      memberOf: r.memberOf ?? [],
      connectionLimit: r.connectionLimit ?? -1,
    })),
    grants: o.grants ?? [],
  };
}

export interface Server {
  adminUrl: string;
  source: "url" | "container";
  /** The settings to read back once connected: serverSettings on a given server, all of them on a container. */
  settings: Readonly<Record<string, string>>;
  /** A container's exit report, undefined while it runs; a given server is never asked. */
  exited(): Promise<string | undefined>;
  stop(): Promise<void>;
}

async function provision(o: HarnessOptions, random: Random, now: number): Promise<Server> {
  const url = o.provision.url;
  if (url !== undefined && url !== "") {
    const local = assertLocalHost(url, o.allowRemote);
    if (!local.ok) throw new Error(local.error.message);
    return {
      adminUrl: url,
      source: "url",
      settings: o.serverSettings ?? {},
      exited: () => Promise.resolve(undefined),
      stop: async () => {},
    };
  }
  const c = o.provision.container;
  if (c === undefined) {
    throw new InvariantError("provision.url is empty and no container is configured");
  }
  const runner = c.docker ?? dockerRunner();
  const owner = systemOwner();
  await reapContainers(runner, { label: c.label, now, staleAfterMs: o.staleAfterMs, owner });
  const settings: Record<string, string> = { ...CONTAINER_SETTINGS };
  if (o.maxConnectionsBudget !== undefined) {
    settings["max_connections"] = String(
      maxConnectionsFor(connectionsNeeded(o.maxConnectionsBudget)),
    );
  }
  Object.assign(settings, o.serverSettings);
  const started: StartedContainer = await startContainer(runner, {
    image: c.image,
    label: c.label,
    ...(c.labels === undefined ? {} : { labels: c.labels }),
    now,
    owner,
    random,
    settings,
  });
  return {
    adminUrl: started.adminUrl,
    source: "container",
    settings: started.settings,
    exited: () => started.exited(),
    stop: () => started.stop(),
  };
}

async function connectAdmin(server: Server, clock: Clock, random: Random): Promise<Client> {
  const rounds = server.source === "container" ? READY_ROUNDS : 1;
  let last = "";
  for (let round = 1; round <= rounds; round++) {
    const made = await connectWithRetry(server.adminUrl, {
      timeoutMs: CONNECT_TIMEOUT_MS,
      clock,
      random,
      backoff: server.source === "container" ? READY_ROUND : URL_BACKOFF,
    });
    if (made.ok) {
      made.value.on("error", () => {});
      return made.value;
    }
    last = made.error.message;
    const exited = await server.exited();
    if (exited !== undefined) {
      throw new Error(`Postgres did not start in the container (${exited})`);
    }
  }
  throw new Error(
    `no Postgres answered at ${redactUrl(server.adminUrl)} (${last}): ` +
      "a missing server fails the database tests, they are never skipped",
  );
}

/** The key a run holds, shared, on its template for as long as it runs; the sweep never drops a held one. */
function liveKey(template: string): string {
  return lockKeyFor(`keel-pg-test:live:${template}`).toString();
}

/** Builds the template, or reuses a finished one with the same fingerprint; returns its seeds. */
async function ensureTemplate(
  admin: Queryable,
  o: HarnessOptions,
  ctx: { adminUrl: string; template: string; fingerprint: string; clock: Clock },
): Promise<Seeds> {
  const lockKey = lockKeyFor(`${o.prefix}:template`).toString();
  await admin.query("select pg_advisory_lock($1::bigint)", [lockKey]);
  try {
    const name = quoteIdentifier(ctx.template, "a template name");
    const { rows } = await admin.query<{ comment: string | null }>(
      "select shobj_description(oid, 'pg_database') as comment from pg_database where datname = $1",
      [ctx.template],
    );
    const mark = rows[0] === undefined ? undefined : parseMark(rows[0].comment);
    const url = databaseUrl(ctx.adminUrl, ctx.template);
    const ready = mark?.state === "ready" && mark.fingerprint === ctx.fingerprint;
    if (!ready) {
      await dropDatabase(admin, ctx.template, { force: true });
      await createDatabase(admin, ctx.template, { clock: ctx.clock });
      const building = { fingerprint: ctx.fingerprint, usedAt: ctx.clock.now() };
      await admin.query(
        `comment on database ${name} is ${literal(formatMark({ ...building, state: "building" }))}`,
      );
      await o.migrate(url);
      if (o.grants !== undefined && o.grants.length > 0) {
        const grants = o.grants;
        await withClient(url, (c) => applyGrants(c, grants));
      }
    }
    const seeds = await withClient(url, (c) => captureSeeds(c));
    const used = { fingerprint: ctx.fingerprint, state: "ready" as const, usedAt: ctx.clock.now() };
    await admin.query(`comment on database ${name} is ${literal(formatMark(used))}`);
    return seeds;
  } finally {
    await admin.query("select pg_advisory_unlock($1::bigint)", [lockKey]);
  }
}

/** A mark is ASCII without quotes (see formatMark), so it is safe as a literal; anything else is a bug. */
function literal(text: string): string {
  if (!/^[\x20-\x7e]*$/.test(text) || text.includes("'")) {
    throw new InvariantError("a template mark is printable ASCII without quotes");
  }
  return `'${text}'`;
}

/**
 * Drops what the sweep picks; a database someone is connected to, or a template a running run holds, is
 * skipped, never forced.
 */
async function sweep(
  admin: Queryable,
  o: HarnessOptions,
  ctx: { salt: string; template: string; now: number },
): Promise<string[]> {
  const stale = staleDatabases({
    prefix: o.prefix,
    salt: ctx.salt,
    template: ctx.template,
    now: ctx.now,
    staleAfterMs: o.staleAfterMs,
    databases: await listDatabases(admin, `${o.prefix}_`),
  });
  const dropped: string[] = [];
  for (const name of stale) {
    if (await hasSessions(admin, name)) continue;
    // A template another run is still using is held by it (liveKey), however old its mark.
    const template = parseDatabaseName(o.prefix, name)?.kind === "template";
    if (template) {
      const { rows } = await admin.query<{ got: boolean }>(
        "select pg_try_advisory_lock($1::bigint) as got",
        [liveKey(name)],
      );
      if (rows[0]?.got !== true) continue;
    }
    try {
      await dropDatabase(admin, name, { force: false });
      dropped.push(name);
    } catch (e) {
      if (errorCode(e) !== "55006") throw e;
    } finally {
      if (template) await admin.query("select pg_advisory_unlock($1::bigint)", [liveKey(name)]);
    }
  }
  return dropped;
}

/**
 * The globalSetup for one Vitest project. In order: the options are checked; the server is a given URL
 * (refused unless local or `allowRemote`) or a container started from the pinned image after stale
 * labelled containers, and those whose starting process is gone, are removed; a server that does not answer fails setup; settings and the connection
 * budget are checked; roles are ensured; the template is reused when its fingerprint matches or built by
 * `migrate` and `grants`, and held (shared) for the run; stale databases of this prefix are swept; the
 * context is provided. The returned teardown drops this run's clones, refreshes the template's `used` mark,
 * releases the template and removes the container it started. A run that exits without its teardown (SIGINT
 * or SIGTERM) still removes its container as the process exits.
 */
export function createGlobalSetup(
  o: HarnessOptions,
): (project: Pick<TestProject, "provide">) => Promise<() => Promise<void>> {
  checkOptions(o);
  return async (project) => {
    const clock = o.clock ?? systemClock();
    const random = o.random ?? systemRandom;
    const now = clock.now();
    const salt = newSalt(now, random);
    const fingerprint = fingerprintOf(o.fingerprint, templateInputs(o));
    const template = templateName(o.prefix, fingerprint);
    const server = await provision(o, random, now);
    let admin: Client | undefined;
    try {
      admin = await connectAdmin(server, clock, random);
      const mismatches = await settingMismatches(admin, server.settings);
      if (mismatches.length > 0) {
        throw new Error(
          `the server's settings differ from serverSettings: ${mismatches.join("; ")}`,
        );
      }
      if (o.maxConnectionsBudget !== undefined) {
        const problem = budgetProblem(
          connectionsNeeded(o.maxConnectionsBudget),
          await connectionLimits(admin),
        );
        if (problem !== undefined) throw new Error(problem);
      }
      const roles: { name: string; password: string }[] = [];
      if (o.roles !== undefined && o.roles.length > 0) {
        const specs = o.roles.map((r): RoleSpec => {
          if (!r.login) return r;
          const password = rolePassword(server.adminUrl, o.prefix, r.name);
          roles.push({ name: r.name, password });
          return { ...r, password: () => Promise.resolve(password) };
        });
        await ensureRoles(admin, specs);
      }
      const seeds = await ensureTemplate(admin, o, {
        adminUrl: server.adminUrl,
        template,
        fingerprint,
        clock,
      });
      // Held on this connection until teardown, so another run's sweep leaves the template alone.
      await admin.query("select pg_advisory_lock_shared($1::bigint)", [liveKey(template)]);
      await sweep(admin, o, { salt, template, now });
      const context: HarnessContext = {
        adminUrl: server.adminUrl,
        prefix: o.prefix,
        salt,
        template,
        fingerprint,
        poolMax: o.maxConnectionsBudget?.poolMax ?? DEFAULT_POOL_MAX,
        roles,
        seeds,
      };
      project.provide(PROVIDE_KEY, context);
    } catch (e) {
      await admin?.end().catch(() => {});
      await server.stop();
      throw new Error(
        `database test setup failed against ${redactUrl(server.adminUrl)} (${server.source}): ${errorText(e)}`,
        { cause: e },
      );
    }
    const held = admin;
    return () =>
      runTeardown([
        () =>
          withClient(server.adminUrl, async (c) => {
            for (const db of await listDatabases(c, runPrefix(o.prefix, salt))) {
              await dropDatabase(c, db.name, { force: true });
            }
            await markUsed(c, o, { template, fingerprint, now: clock.now() });
          }),
        () => held.end(),
        () => server.stop(),
      ]);
  };
}

/** Refreshes the template's `used` mark, if it is still the ready template of this fingerprint. */
async function markUsed(
  admin: Queryable,
  o: HarnessOptions,
  ctx: { template: string; fingerprint: string; now: number },
): Promise<void> {
  const lockKey = lockKeyFor(`${o.prefix}:template`).toString();
  await admin.query("select pg_advisory_lock($1::bigint)", [lockKey]);
  try {
    const { rows } = await admin.query<{ comment: string | null }>(
      "select shobj_description(oid, 'pg_database') as comment from pg_database where datname = $1",
      [ctx.template],
    );
    const mark = rows[0] === undefined ? undefined : parseMark(rows[0].comment);
    if (mark?.state !== "ready" || mark.fingerprint !== ctx.fingerprint) return;
    const used = formatMark({ ...mark, usedAt: ctx.now });
    await admin.query(
      `comment on database ${quoteIdentifier(ctx.template, "a template name")} is ${literal(used)}`,
    );
  } finally {
    await admin.query("select pg_advisory_unlock($1::bigint)", [lockKey]);
  }
}

/**
 * Runs a teardown's steps in order: every step runs even when one before it failed, so the server is
 * stopped whatever happened to the clones, and the first failure is rethrown at the end.
 */
export async function runTeardown(steps: readonly (() => Promise<void>)[]): Promise<void> {
  const failures: unknown[] = [];
  for (const step of steps) {
    try {
      await step();
    } catch (e) {
      failures.push(e);
    }
  }
  if (failures.length > 0) throw failures[0];
}
