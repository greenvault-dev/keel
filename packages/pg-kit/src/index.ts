// The Postgres runtime: guarded pools, connect with retry, transaction-local RLS settings, advisory
// locks and the runtime-role check. Every entry of this package runs on Node.
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import {
  type BackoffPolicy,
  backoffDelay,
  type Clock,
  checkBackoffPolicy,
  errorCode,
  type Random,
  retry,
  sleep,
} from "@keel-kit/base";
import { type Logger, noopLogger } from "@keel-kit/log";
import {
  defineFailures,
  err,
  type FailureOf,
  type Failures,
  InvariantError,
  ok,
  type Result,
} from "@keel-kit/result";
import { type Client, Pool, type PoolClient } from "pg";
import { z } from "zod";
import { connectOnce } from "./internal/connect.ts";
import { checkIdentifier, checkLockKey, errorText, rollbackQuietly } from "./internal/sql.ts";

// Checked identifiers and error text, the rules pg-kit applies to every name it interpolates.
export {
  checkIdentifier,
  checkUnreserved,
  errorText,
  MAX_IDENTIFIER_BYTES,
  qualifiedName,
  quoteIdentifier,
} from "./internal/sql.ts";

/**
 * The one query seam: a pg Pool, PoolClient or Client satisfies it, and ./orm adapts a Drizzle or
 * Kysely transaction to it. `rows` come back as pg parses them: BIGINT and NUMERIC as strings,
 * TIMESTAMPTZ as Date.
 */
export interface Queryable {
  // oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- the row type is the caller's claim, as in pg's own query<R>
  query<R = Record<string, unknown>>(
    text: string,
    params?: unknown[],
  ): Promise<{ rows: R[]; rowCount: number | null }>;
}

// ---------------------------------------------------------------------------------------------------
// Pools

export interface PoolOptions {
  url: string;
  /** Shown in pg_stat_activity, so a connection can be traced to the service that holds it. */
  applicationName: string;
  max: number;
  /** How long a caller waits for a free connection; default 10 000. Never unbounded. */
  connectionTimeoutMs?: number;
  /** How long an idle connection stays open; pg's default (10 000) when omitted. */
  idleTimeoutMs?: number;
  /** The server-side statement_timeout of every connection. */
  statementTimeoutMs?: number;
  /**
   * The search_path of every connection, sent in the startup packet so no SET can race a checkout.
   * Each entry is a lower-case identifier.
   */
  searchPath?: readonly string[];
  /** Idle errors are logged here, never thrown. */
  logger?: Logger;
}

const DEFAULT_CONNECTION_TIMEOUT_MS = 10_000;

function checkTimeout(ms: number | undefined, what: string): void {
  if (ms !== undefined && !(Number.isInteger(ms) && ms > 0)) {
    throw new InvariantError(`${what} is a whole number of milliseconds above 0`);
  }
}

/**
 * The one pool constructor: application name, bounded checkout wait, statement timeout, a pinned
 * search_path, and guards so that an error on an idle or checked-out connection is logged and never
 * crashes the process.
 */
export function createPool(o: PoolOptions): Pool {
  checkTimeout(o.connectionTimeoutMs, "connectionTimeoutMs");
  checkTimeout(o.idleTimeoutMs, "idleTimeoutMs");
  checkTimeout(o.statementTimeoutMs, "statementTimeoutMs");
  if (!(Number.isInteger(o.max) && o.max > 0)) {
    throw new InvariantError("max is a whole number above 0");
  }
  const searchPath = o.searchPath?.map((s) => checkIdentifier(s, "a searchPath entry"));
  if (searchPath?.length === 0) throw new InvariantError("searchPath needs at least one schema");
  const pool = new Pool({
    connectionString: o.url,
    application_name: o.applicationName,
    max: o.max,
    connectionTimeoutMillis: o.connectionTimeoutMs ?? DEFAULT_CONNECTION_TIMEOUT_MS,
    ...(o.idleTimeoutMs === undefined ? {} : { idleTimeoutMillis: o.idleTimeoutMs }),
    ...(o.statementTimeoutMs === undefined ? {} : { statement_timeout: o.statementTimeoutMs }),
    ...(searchPath === undefined ? {} : { options: `-c search_path=${searchPath.join(",")}` }),
  });
  return guardPool(pool, o.logger);
}

/** Something that can carry an "error" listener: a pg Pool, a pg Client, or an emitter like them. */
function isEmitter(x: unknown): x is EventEmitter {
  return x instanceof EventEmitter;
}

/**
 * Guards a pool or client built elsewhere so that a connection error is logged and never crashes the
 * process. It adds an "error" listener to the target: pg-pool emits an idle client's error (a restart,
 * an idle timeout, pg_terminate_backend) on the pool and drops the client itself, so logging is all
 * that is needed. On a pool it also gives every client the pool opens from now on an "error" listener
 * of its own: pg-pool listens only on idle clients, so a checked-out client whose backend dies between
 * queries would otherwise emit "error" with no listener, which throws. Call it before the first
 * checkout; clients opened earlier stay unguarded.
 */
export function guardPool<P extends { on(e: "error", fn: (e: Error) => void): unknown }>(
  pool: P,
  logger?: Logger,
): P {
  const log = logger ?? noopLogger;
  pool.on("error", (e) => {
    log.warn("pg.pool.idle_error", { err: e });
  });
  // A pg Pool emits "connect" with each new client; a pg Client emits it with no argument.
  if (isEmitter(pool)) {
    pool.on("connect", (client: unknown) => {
      if (!isEmitter(client) || client === pool) return;
      client.on("error", (e: unknown) => {
        log.debug("pg.client.error", { err: e });
      });
    });
  }
  return pool;
}

// ---------------------------------------------------------------------------------------------------
// Connect with retry

export const ConnectFailures: Failures<{ timeout: { attempts: number } }> = defineFailures({
  timeout: z.object({ attempts: z.number() }),
});
export type ConnectFailure = FailureOf<typeof ConnectFailures>;

/**
 * Opens one Client, retrying through base `retry` under `backoff`. Its one failure is `timeout`,
 * whatever stopped the connects: a wrong password ends as `timeout` too, so alert on the cause (its
 * SQLSTATE ends the message), not on the kind. `timeoutMs` bounds each connect on the clock. Every
 * failed connect is retried, authentication errors included: under password authentication a role
 * that its operator has not yet created answers 28P01 exactly as a wrong password does. When the
 * policy's attempts are spent, `attempts` counts every connect made, the first included, and the cause
 * is the last connect error. The caller owns the client: attach an "error" listener (`guardPool` works
 * on a client) and end it.
 */
export async function connectWithRetry(
  url: string,
  o: { timeoutMs: number; clock: Clock; random: Random; backoff: BackoffPolicy },
): Promise<Result<Client, ConnectFailure>> {
  checkTimeout(o.timeoutMs, "timeoutMs");
  const result = await retry(
    async (attempt): Promise<Result<Client, ConnectFailure>> => {
      const made = await connectOnce({ connectionString: url }, o.timeoutMs, o.clock);
      if (made.ok) return ok(made.client);
      return err(
        ConnectFailures.make(
          "timeout",
          `no connection after ${attempt} attempt(s): ${errorText(made.cause)}`,
          { attempts: attempt },
          made.cause,
        ),
      );
    },
    { policy: o.backoff, clock: o.clock, random: o.random },
  );
  if (result.ok) return result;
  if (result.error.kind === "aborted") {
    throw new InvariantError("connectWithRetry passes no signal, so retry cannot abort");
  }
  return err(result.error);
}

// ---------------------------------------------------------------------------------------------------
// Transaction-local settings

/** Row-level-security settings, such as `{ "app.account_id": id }`: dotted names, non-empty values. */
export type ScopeSettings = Readonly<Record<string, string>>;

/** A custom setting name: two or more dotted parts. Built-in settings such as `role` are refused. */
const SETTING_NAME = /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)+$/;

/**
 * One statement that sets every entry transaction-locally: `select set_config($1, $2, true), ...`.
 * An empty map, a name that is not a dotted custom setting, or an empty value is a bug.
 */
export function settingsStatement(s: ScopeSettings): { text: string; values: string[] } {
  const entries = Object.entries(s);
  if (entries.length === 0) throw new InvariantError("scope settings may not be empty");
  const calls: string[] = [];
  const values: string[] = [];
  for (const [name, value] of entries) {
    if (!SETTING_NAME.test(name)) {
      throw new InvariantError("a scope setting name is a dotted custom setting, such as app.id");
    }
    if (value === "") throw new InvariantError(`scope setting ${name} has an empty value`);
    calls.push(`set_config($${values.length + 1}, $${values.length + 2}, true)`);
    values.push(name, value);
  }
  return { text: `select ${calls.join(", ")}`, values };
}

/** serialization_failure and deadlock_detected: the transaction may succeed when run again. */
const RETRYABLE = new Set(["40001", "40P01"]);

/**
 * The pause before each serializable retry when none is given: a ceiling of 20 ms that doubles per
 * retry up to 1 s, with equal jitter, so every pause lasts at least half its ceiling. A retry taken at
 * once can start before the winning transaction's commit is visible and meet the same conflict again.
 */
export const SERIALIZABLE_BACKOFF: BackoffPolicy = { baseMs: 20, maxMs: 1_000, jitter: "equal" };

/** A SERIALIZABLE transaction and its retry: `retries` is the budget, `backoff` the pause before each. */
export interface SerializableOptions {
  /** How many times fn runs again after a 40001 or 40P01; a whole number >= 0. */
  retries: number;
  /** The pause before each retry; default SERIALIZABLE_BACKOFF. Its maxAttempts must be unset. */
  backoff?: BackoffPolicy;
  clock: Clock;
  random: Random;
}

/** How withTransaction and withSettings run their transaction. */
export interface TransactionOptions {
  /** REPEATABLE READ READ ONLY: one consistent snapshot. */
  snapshot?: true;
  /** SERIALIZABLE, run again on 40001 or 40P01. */
  serializable?: SerializableOptions;
}

/**
 * Runs fn in one transaction on one pooled connection, with the settings applied transaction-locally
 * as its first statement, so nothing leaks to the connection's next borrower. Commits when fn
 * resolves and rolls back when it throws, rethrowing. `snapshot` makes the transaction REPEATABLE READ
 * READ ONLY (one consistent snapshot). `serializable` makes it SERIALIZABLE and runs it again, up to
 * `retries` more times, when it fails with 40001 or 40P01, pausing before each retry under `backoff` on
 * the clock with the connection returned; fn must be safe to run again. A connection whose rollback
 * fails, or that reported an error while checked out, is destroyed instead of returned. An empty
 * settings map is a bug; a transaction that needs no settings uses withTransaction.
 */
export async function withSettings<T>(
  pool: Pool,
  s: ScopeSettings,
  fn: (tx: PoolClient) => Promise<T>,
  o?: TransactionOptions,
): Promise<T> {
  return runTransaction(pool, settingsStatement(s), fn, o);
}

/**
 * withSettings without settings, for tables without row-level security: the same transaction, isolation
 * options, serializable retry, rollback and connection handling, with fn's statements first.
 */
export async function withTransaction<T>(
  pool: Pool,
  fn: (tx: PoolClient) => Promise<T>,
  o?: TransactionOptions,
): Promise<T> {
  return runTransaction(pool, undefined, fn, o);
}

async function runTransaction<T>(
  pool: Pool,
  statement: { text: string; values: string[] } | undefined,
  fn: (tx: PoolClient) => Promise<T>,
  o: TransactionOptions | undefined,
): Promise<T> {
  const serializable = o?.serializable;
  const retries = serializable?.retries ?? 0;
  if (!(Number.isInteger(retries) && retries >= 0)) {
    throw new InvariantError("serializable.retries is a whole number >= 0");
  }
  const backoff = serializable?.backoff ?? SERIALIZABLE_BACKOFF;
  if (serializable !== undefined) {
    checkBackoffPolicy(backoff);
    if (backoff.maxAttempts !== undefined) {
      throw new InvariantError(
        "serializable.retries is the budget; leave backoff.maxAttempts unset",
      );
    }
  }
  const isolation =
    serializable !== undefined ? "SERIALIZABLE" : o?.snapshot ? "REPEATABLE READ" : undefined;
  const begin = [
    "BEGIN",
    ...(isolation === undefined ? [] : [`ISOLATION LEVEL ${isolation}`]),
    ...(o?.snapshot ? ["READ ONLY"] : []),
  ].join(" ");
  // attempt numbers every run of fn from 1, as base's backoffDelay counts calls.
  for (let attempt = 1; ; attempt++) {
    const client = await pool.connect();
    let broken: Error | undefined;
    const onError = (e: Error): void => {
      broken = e;
    };
    client.on("error", onError);
    let destroy: Error | undefined;
    try {
      await client.query(begin);
      if (statement !== undefined) await client.query(statement.text, statement.values);
      const value = await fn(client);
      await client.query("COMMIT");
      return value;
    } catch (e) {
      const rolledBack = await rollbackQuietly(client);
      if (!rolledBack) destroy = e instanceof Error ? e : new Error(errorText(e));
      const again =
        serializable !== undefined && attempt <= retries && RETRYABLE.has(errorCode(e) ?? "");
      if (!again) throw e;
    } finally {
      client.removeListener("error", onError);
      client.release(destroy ?? broken);
    }
    // Only a serializable retry gets here; the connection is back in the pool while it waits.
    if (serializable === undefined) throw new InvariantError("only a serializable run retries");
    const pause = backoffDelay(backoff, attempt, serializable.random);
    if (pause === null) throw new InvariantError("a policy without maxAttempts always has a delay");
    await sleep(pause, { clock: serializable.clock });
  }
}

/** The value of a setting in the current transaction or session, undefined when unset or empty. */
export async function currentSetting(q: Queryable, name: string): Promise<string | undefined> {
  const { rows } = await q.query<{ value: string | null }>(
    "select current_setting($1, true) as value",
    [name],
  );
  const value = rows[0]?.value;
  return value === null || value === undefined || value === "" ? undefined : value;
}

// ---------------------------------------------------------------------------------------------------
// Advisory locks

/** Takes a transaction-level advisory lock, released at commit or rollback. Waits until granted. */
export async function xactLock(tx: Queryable, key: bigint): Promise<void> {
  await tx.query("select pg_advisory_xact_lock($1::bigint)", [checkLockKey(key)]);
}

/**
 * A stable advisory-lock key for a namespace: the first 8 bytes of its SHA-256 as a signed 64-bit
 * integer. The same namespace gives the same key in every process and release.
 */
export function lockKeyFor(namespace: string): bigint {
  if (namespace === "") throw new InvariantError("a lock namespace may not be empty");
  const digest = createHash("sha256").update(namespace, "utf8").digest();
  return digest.readBigInt64BE(0);
}

// ---------------------------------------------------------------------------------------------------
// Runtime-role check

export const ROLE_PROBLEMS = [
  "wrong_user",
  "superuser",
  "bypasses_rls",
  "owns_relations",
  "member_of_owner",
] as const;
export type RoleProblem = (typeof ROLE_PROBLEMS)[number];

export const RoleFailures: Failures<{
  role_invalid: { problems: { kind: RoleProblem; detail: string }[] };
}> = defineFailures({
  role_invalid: z.object({
    problems: z.array(z.object({ kind: z.enum(ROLE_PROBLEMS), detail: z.string() })),
  }),
});
export type RoleFailure = FailureOf<typeof RoleFailures>;

const OWNED_SHOWN = 10;

interface RoleRow {
  user: string;
  superuser: boolean;
  bypass_rls: boolean;
  member_of_owner: boolean;
  owned: string[];
  owned_count: number;
}

/**
 * Checks that the connection runs as the unprivileged runtime role that row-level security binds:
 * the expected user, not a superuser, without BYPASSRLS, owning no relation in this database (an owner
 * skips RLS unless it is forced) and not a member of the owner role. Every problem found is reported.
 */
export async function checkRuntimeRole(
  q: Queryable,
  o: { expected: string; ownerRole: string },
): Promise<Result<void, RoleFailure>> {
  const { rows } = await q.query<RoleRow>(
    `select current_user::text as "user", r.rolsuper as superuser, r.rolbypassrls as bypass_rls,
       case when exists (select 1 from pg_roles where rolname = $1)
            then pg_has_role(current_user, $1::text, 'MEMBER') else false end as member_of_owner,
       array(select n.nspname || '.' || c.relname from pg_class c
               join pg_namespace n on n.oid = c.relnamespace
              where c.relowner = r.oid and c.relkind in ('r', 'p', 'v', 'm', 'f', 'S')
                and n.nspname not in ('pg_catalog', 'information_schema')
                and n.nspname !~ '^pg_(toast|temp)'
              order by 1 limit ${OWNED_SHOWN}) as owned,
       (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
         where c.relowner = r.oid and c.relkind in ('r', 'p', 'v', 'm', 'f', 'S')
           and n.nspname not in ('pg_catalog', 'information_schema')
           and n.nspname !~ '^pg_(toast|temp)')::int as owned_count
     from pg_roles r where r.rolname = current_user`,
    [o.ownerRole],
  );
  const row = rows[0];
  if (row === undefined) throw new InvariantError("current_user has no pg_roles row");
  const problems: { kind: RoleProblem; detail: string }[] = [];
  if (row.user !== o.expected) {
    problems.push({
      kind: "wrong_user",
      detail: `connected as "${row.user}", expected "${o.expected}"`,
    });
  }
  if (row.superuser) problems.push({ kind: "superuser", detail: `"${row.user}" is a superuser` });
  if (row.bypass_rls) {
    problems.push({ kind: "bypasses_rls", detail: `"${row.user}" has BYPASSRLS` });
  }
  if (row.owned_count > 0) {
    const more =
      row.owned_count > row.owned.length ? ` and ${row.owned_count - row.owned.length} more` : "";
    problems.push({
      kind: "owns_relations",
      detail: `"${row.user}" owns ${row.owned.join(", ")}${more}`,
    });
  }
  if (row.member_of_owner) {
    problems.push({
      kind: "member_of_owner",
      detail: `"${row.user}" is a member of the owner role "${o.ownerRole}"`,
    });
  }
  if (problems.length === 0) return ok();
  return err(
    RoleFailures.make(
      "role_invalid",
      `the runtime role is unsafe: ${problems.map((p) => p.kind).join(", ")}`,
      { problems },
    ),
  );
}
