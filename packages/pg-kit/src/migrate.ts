// Forward-only migrations: SQL files with checksums, pluggable appliers, and one runner that applies
// them on a dedicated connection under a session advisory lock.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { type Clock, sleep } from "@keel-kit/base";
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
import { Client, type ClientBase } from "pg";
import { z } from "zod";
import type { Queryable } from "./index.ts";
import { checkRunOptions, connectionFailed, runOnClient } from "./internal/run.ts";
import {
  attemptQuietly,
  checkUnreserved,
  isDuplicateSchema,
  qualifiedName,
  rollbackQuietly,
} from "./internal/sql.ts";

// The runner reports these in `failed.invalidIndexes`; pg-test's ./drift re-exports this same query.
export { invalidIndexes } from "./internal/run.ts";

// ---------------------------------------------------------------------------------------------------
// Migrations

/**
 * One forward-only migration. `checksum` is the SHA-256 (hex) of the SQL with line endings normalised
 * to LF; a change to an applied migration's checksum is drift. A migration whose first line is
 * `-- migrate: no-transaction` runs outside a transaction and must then hold one statement:
 * defineMigration refuses a second one.
 */
export interface Migration {
  id: string;
  sql: string;
  transactional: boolean;
  checksum: string;
}

/** The first line that marks a migration to run outside a transaction. */
export const NO_TRANSACTION_MARKER = "-- migrate: no-transaction";

const MIGRATION_ID = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;

/**
 * Builds a Migration from an id and its SQL: reads the marker and computes the checksum. A
 * no-transaction migration with a second statement is a bug: Postgres would run both as one implicit
 * transaction, where CREATE INDEX CONCURRENTLY and its kind fail with 25001.
 */
export function defineMigration(o: { id: string; sql: string }): Migration {
  if (!MIGRATION_ID.test(o.id)) {
    throw new InvariantError(`a migration id must match ${String(MIGRATION_ID)}`);
  }
  const sql = o.sql.replace(/\r\n?/g, "\n");
  const firstLine = sql.split("\n", 1)[0]?.trim() ?? "";
  const transactional = firstLine !== NO_TRANSACTION_MARKER;
  if (!transactional && holdsSeveralStatements(sql)) {
    throw new InvariantError(
      `migration ${o.id} is marked no-transaction and holds more than one statement: ` +
        "split it into one migration per statement",
    );
  }
  return {
    id: o.id,
    sql,
    transactional,
    checksum: createHash("sha256").update(sql, "utf8").digest("hex"),
  };
}

/** A dollar-quote opener such as `$$` or `$body$`; `$1` is a parameter, not a quote. */
const DOLLAR_TAG = /\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/y;
const IDENTIFIER_CHAR = /[A-Za-z0-9_$]/;
const BEGIN_ATOMIC = /\bbegin\s+atomic\b/i;

/**
 * Whether sql holds a statement after a `;`. Comments (nested block comments too), string literals,
 * quoted identifiers and dollar-quoted bodies are skipped, so a `;` inside them ends nothing. Text with
 * `BEGIN ATOMIC` (a function body whose own statements end in `;`) is not judged.
 */
function holdsSeveralStatements(sql: string): boolean {
  if (BEGIN_ATOMIC.test(sql)) return false;
  let ended = false;
  let i = 0;
  while (i < sql.length) {
    const ch = sql[i] ?? "";
    if (sql.startsWith("--", i)) {
      const eol = sql.indexOf("\n", i);
      i = eol === -1 ? sql.length : eol + 1;
      continue;
    }
    if (sql.startsWith("/*", i)) {
      i = endOfBlockComment(sql, i);
      continue;
    }
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch === ";") {
      ended = true;
      i++;
      continue;
    }
    if (ended) return true;
    const before = sql[i - 1] ?? "";
    if (ch === "'") {
      // E'...' takes backslash escapes; a plain literal does not (standard_conforming_strings).
      const escapes = /[eE]/.test(before) && !IDENTIFIER_CHAR.test(sql[i - 2] ?? "");
      i = endOfQuoted(sql, i, "'", escapes);
      continue;
    }
    if (ch === '"') {
      i = endOfQuoted(sql, i, '"', false);
      continue;
    }
    if (ch === "$" && !IDENTIFIER_CHAR.test(before)) {
      DOLLAR_TAG.lastIndex = i;
      const tag = DOLLAR_TAG.exec(sql)?.[0];
      if (tag !== undefined) {
        const close = sql.indexOf(tag, i + tag.length);
        i = close === -1 ? sql.length : close + tag.length;
        continue;
      }
    }
    i++;
  }
  return false;
}

/** The index after the block comment that opens at i; block comments nest in Postgres. */
function endOfBlockComment(sql: string, i: number): number {
  let depth = 0;
  let at = i;
  while (at < sql.length) {
    if (sql.startsWith("/*", at)) {
      depth++;
      at += 2;
    } else if (sql.startsWith("*/", at)) {
      depth--;
      at += 2;
      if (depth === 0) return at;
    } else {
      at++;
    }
  }
  return at;
}

/** The index after the quoted text that opens at i; a doubled quote is an escaped one. */
function endOfQuoted(sql: string, i: number, quote: string, backslashes: boolean): number {
  let at = i + 1;
  while (at < sql.length) {
    const ch = sql[at];
    if (backslashes && ch === "\\") {
      at += 2;
    } else if (ch === quote) {
      if (sql[at + 1] !== quote) return at + 1;
      at += 2;
    } else {
      at++;
    }
  }
  return at;
}

/**
 * The `.sql` files directly in dir, in byte order of their names; the id is the name without `.sql`.
 * Other files and folders are ignored. A missing or unreadable folder is a bug: migrations ship with
 * the code that runs them.
 */
export function sqlDir(dir: URL): Migration[] {
  const path = fileURLToPath(dir);
  let names: string[];
  try {
    names = readdirSync(path, { withFileTypes: true })
      .filter((e) => e.isFile() && e.name.endsWith(".sql"))
      .map((e) => e.name);
  } catch (e) {
    throw new InvariantError("the migrations folder cannot be read", { cause: e });
  }
  names.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return names.map((name) =>
    defineMigration({
      id: name.slice(0, -".sql".length),
      sql: readFileSync(join(path, name), "utf8"),
    }),
  );
}

// ---------------------------------------------------------------------------------------------------
// Appliers

/**
 * One family of migrations under the runner's lock. `pending` lists the ids still to apply and must
 * work for a role that may only read the ledger. `apply` applies them in order on the locked
 * connection, each under the given lock_timeout and statement_timeout, and returns the ids applied; it
 * throws on the first failure, leaving that id pending. `drift`, when present, lists applied ids whose
 * recorded checksum differs from the code's.
 */
export interface Applier {
  name: string;
  pending(c: Queryable): Promise<string[]>;
  apply(c: ClientBase, o: { lockTimeout: string; statementTimeout: string }): Promise<string[]>;
  drift?(c: Queryable): Promise<string[]>;
}

interface LedgerRow {
  id: string;
  checksum: string;
}

/**
 * Applies migrations recorded in a ledger table (`table` or `schema.table`, created on first apply).
 * A transactional migration and its ledger row commit together; a no-transaction migration runs
 * alone, then its row is written. Ledger rows the code does not know (a newer release migrated first)
 * are ignored.
 */
export function ledgerApplier(o: { migrations: readonly Migration[]; ledger: string }): Applier {
  const { schema, table } = qualifiedName(o.ledger, "the ledger name");
  // The first apply creates the schema, and Postgres refuses to create one named pg_*.
  if (schema !== undefined) checkUnreserved(schema, "the ledger's schema");
  const ledger = schema === undefined ? `"${table}"` : `"${schema}"."${table}"`;
  const ids = new Set<string>();
  for (const m of o.migrations) {
    if (ids.has(m.id)) throw new InvariantError(`migration id ${m.id} appears twice`);
    ids.add(m.id);
  }

  const recorded = async (c: Queryable): Promise<Map<string, string> | undefined> => {
    const exists = await c.query<{ found: string | null }>(
      "select to_regclass($1)::text as found",
      [ledger],
    );
    if (exists.rows[0]?.found === null || exists.rows[0]?.found === undefined) return undefined;
    const { rows } = await c.query<LedgerRow>(`select id, checksum from ${ledger}`);
    return new Map(rows.map((r) => [r.id, r.checksum]));
  };

  const pendingOf = (done: Map<string, string> | undefined): Migration[] =>
    o.migrations.filter((m) => done === undefined || !done.has(m.id));

  return {
    name: `ledger:${o.ledger}`,
    async pending(c) {
      return pendingOf(await recorded(c)).map((m) => m.id);
    },
    async drift(c) {
      const done = await recorded(c);
      if (done === undefined) return [];
      return o.migrations
        .filter((m) => done.has(m.id) && done.get(m.id) !== m.checksum)
        .map((m) => m.id);
    },
    async apply(c, t) {
      if (schema !== undefined) await ensureLedgerSchema(c, schema);
      await c.query(
        `create table if not exists ${ledger} (id text primary key, checksum text not null,
           applied_at timestamptz not null default now())`,
      );
      const applied: string[] = [];
      for (const m of pendingOf(await recorded(c))) {
        if (m.transactional) {
          await c.query("BEGIN");
          try {
            await c.query(
              "select set_config('lock_timeout', $1, true), set_config('statement_timeout', $2, true)",
              [t.lockTimeout, t.statementTimeout],
            );
            await c.query(m.sql);
            await c.query(`insert into ${ledger} (id, checksum) values ($1, $2)`, [
              m.id,
              m.checksum,
            ]);
            await c.query("COMMIT");
          } catch (e) {
            await rollbackQuietly(c);
            throw e;
          }
        } else {
          await withSessionTimeouts(c, t, async () => {
            await c.query(m.sql);
          });
          await c.query(`insert into ${ledger} (id, checksum) values ($1, $2)`, [m.id, m.checksum]);
        }
        applied.push(m.id);
      }
      return applied;
    },
  };
}

async function ensureLedgerSchema(c: ClientBase, schema: string): Promise<void> {
  try {
    await c.query(`create schema if not exists "${schema}"`);
  } catch (e) {
    // Another runner under another lock created it first: the schema exists.
    if (!isDuplicateSchema(e)) throw e;
  }
}

/**
 * Runs fn with session-level timeouts, then puts the previous values back. When fn throws, its error
 * is the one that propagates: a failure to restore is swallowed then, not raised over it.
 */
async function withSessionTimeouts<T>(
  c: ClientBase,
  t: { lockTimeout: string; statementTimeout: string },
  fn: () => Promise<T>,
): Promise<T> {
  const { rows } = await c.query<{ lock: string; statement: string }>(
    "select current_setting('lock_timeout') as lock, current_setting('statement_timeout') as statement",
  );
  const previous = rows[0];
  if (previous === undefined) throw new InvariantError("current_setting returned no row");
  await c.query(
    "select set_config('lock_timeout', $1, false), set_config('statement_timeout', $2, false)",
    [t.lockTimeout, t.statementTimeout],
  );
  const restore = (): Promise<unknown> =>
    c.query(
      "select set_config('lock_timeout', $1, false), set_config('statement_timeout', $2, false)",
      [previous.lock, previous.statement],
    );
  let value: T;
  try {
    value = await fn();
  } catch (e) {
    // fn may have left its own transaction aborted, where the restore would fail too and replace fn's
    // error: roll back first, restore quietly, and rethrow fn's error.
    await rollbackQuietly(c);
    await attemptQuietly(restore);
    throw e;
  }
  await restore();
  return value;
}

/**
 * An applier around the caller's own migration system (an ORM migrator, a job queue's installer),
 * run under the same lock. Its apply runs with the given timeouts set on the session; when it throws,
 * any transaction it left is rolled back, the timeouts are put back, and its own error propagates.
 */
export function callbackApplier(o: {
  name: string;
  pending: Applier["pending"];
  apply(c: ClientBase): Promise<string[]>;
}): Applier {
  return {
    name: o.name,
    pending: o.pending,
    apply: (c, t) => withSessionTimeouts(c, t, () => o.apply(c)),
  };
}

// ---------------------------------------------------------------------------------------------------
// The runner

/**
 * The outcome of a run; the status is domain data. `failed.applier` is "" when the connection or the
 * lock failed, before any applier ran or at the unlock; `id` is the migration that failed when it is
 * known. `failed.applied` lists, in order, the ids this run applied and committed before it failed,
 * across every applier: the schema has changed even though the run failed.
 */
export type MigrateResult =
  | { status: "applied"; ids: string[] }
  | { status: "current" }
  | { status: "lock_wait_exceeded" }
  | {
      status: "failed";
      applier: string;
      id?: string;
      error: string;
      applied: string[];
      invalidIndexes: string[];
    }
  | { status: "drift"; ids: string[] };

export interface MigrateOptions {
  /**
   * A URL for a connection of its own (ended afterwards), or a client the caller owns. Either must be
   * a direct or session-pooled connection: a session advisory lock means nothing through a
   * transaction pooler. A given client must not run anything else during the call.
   */
  connection: { directUrl: string } | { client: ClientBase };
  lockKey: bigint;
  appliers: readonly Applier[];
  /** How long to wait for another runner's lock; 0 tries once. */
  lockWaitMs: number;
  /** lock_timeout for each migration, such as "5s". */
  lockTimeout: string;
  /** statement_timeout for each migration, such as "5min". */
  statementTimeout: string;
  clock: Clock;
  logger?: Logger;
}

/**
 * Applies every applier's pending migrations, in order, under a session advisory lock. Drift in any
 * applier stops the run before anything is applied. A second runner waits up to lockWaitMs and then
 * finds nothing pending (`current`) or gives up (`lock_wait_exceeded`). A transaction a failing
 * applier left open or aborted is rolled back before the lock is released, so a given client comes
 * back outside any transaction with the lock released; when the unlock fails all the same (the
 * connection broke), the result is `failed` with applier "", and the caller ends that client. A lock
 * key outside int64 is a bug, refused before connecting. A failed result lists in `applied` the ids
 * the run committed before the failure, and the failing applier's share is logged as
 * `pg.migrate.applied` too.
 */
export async function runMigrations(o: MigrateOptions): Promise<MigrateResult> {
  // A bug in the options throws before any connection, whether or not the database answers.
  checkRunOptions(o);
  const logger = o.logger ?? noopLogger;
  const run = {
    lockKey: o.lockKey,
    appliers: o.appliers,
    lockWaitMs: o.lockWaitMs,
    lockTimeout: o.lockTimeout,
    statementTimeout: o.statementTimeout,
    clock: o.clock,
    logger,
  };
  if ("client" in o.connection) return (await runOnClient(o.connection.client, run)).result;
  const client = new Client({ connectionString: o.connection.directUrl });
  client.on("error", (e) => {
    logger.warn("pg.migrate.connection_error", { err: e });
  });
  try {
    await client.connect();
  } catch (e) {
    logger.error("pg.migrate.failed", { applier: "", err: e });
    await attemptQuietly(() => client.end());
    return connectionFailed(e);
  }
  try {
    return (await runOnClient(client, run)).result;
  } finally {
    // Ending the session releases the lock even when the unlock failed.
    await attemptQuietly(() => client.end());
  }
}

// ---------------------------------------------------------------------------------------------------
// Waiting for another process's run

export const PendingFailures: Failures<{ pending: { applier: string; ids: string[] } }> =
  defineFailures({
    pending: z.object({ applier: z.string(), ids: z.array(z.string()) }),
  });
export type PendingFailure = FailureOf<typeof PendingFailures>;

/** How often waitForMigrations looks again. */
const WAIT_INTERVAL_MS = 1_000;

/**
 * Waits until no applier has pending migrations, checking at once and then every second on the clock,
 * for at most timeoutMs. For a service that starts beside the process that migrates. A check that
 * fails (the ledger is not readable yet) counts as pending, and the failure carries its error as the
 * cause. `pending` names the first applier still pending at the end.
 */
export async function waitForMigrations(o: {
  q: Queryable;
  appliers: readonly Applier[];
  timeoutMs: number;
  clock: Clock;
}): Promise<Result<void, PendingFailure>> {
  if (!(Number.isFinite(o.timeoutMs) && o.timeoutMs >= 0)) {
    throw new InvariantError("timeoutMs is a finite number >= 0");
  }
  const deadline = o.clock.now() + o.timeoutMs;
  for (;;) {
    let first: { applier: string; ids: string[]; cause?: unknown } | undefined;
    for (const applier of o.appliers) {
      try {
        const ids = await applier.pending(o.q);
        if (ids.length > 0) {
          first = { applier: applier.name, ids };
          break;
        }
      } catch (e) {
        first = { applier: applier.name, ids: [], cause: e };
        break;
      }
    }
    if (first === undefined) return ok();
    const remaining = deadline - o.clock.now();
    if (remaining <= 0) {
      return err(
        PendingFailures.make(
          "pending",
          `migrations still pending in ${first.applier}`,
          { applier: first.applier, ids: first.ids },
          first.cause,
        ),
      );
    }
    await sleep(Math.min(WAIT_INTERVAL_MS, remaining), { clock: o.clock });
  }
}
