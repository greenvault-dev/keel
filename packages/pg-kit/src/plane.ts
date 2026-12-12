// Schema-per-tenant planes: a derived schema name, a race-tolerant CREATE SCHEMA, and a migration run
// under the schema's own lock key with search_path pinned to the schema.
import { createHash } from "node:crypto";
import type { Clock } from "@keel-kit/base";
import { type Logger, noopLogger } from "@keel-kit/log";
import { InvariantError, isInvariantError } from "@keel-kit/result";
import type { Pool, PoolClient } from "pg";
import { lockKeyFor, type Queryable } from "./index.ts";
import { checkRunOptions, connectionFailed, type RunOptions, runOnClient } from "./internal/run.ts";
import {
  attemptQuietly,
  checkUnreserved,
  isDuplicateSchema,
  MAX_IDENTIFIER_BYTES,
} from "./internal/sql.ts";
import type { Applier, MigrateResult } from "./migrate.ts";

/** "_" plus 8 hex characters of the mapped id's SHA-256, appended when a name is shortened. */
const HASH_SUFFIX_LENGTH = 9;
/** The longest name kept as it is: a longer one is shortened to this and gets the hash suffix. */
const MAX_PLAIN_BYTES = MAX_IDENTIFIER_BYTES - HASH_SUFFIX_LENGTH;
const MAX_PREFIX_BYTES = MAX_PLAIN_BYTES - 2;

/**
 * The schema of one tenant: `<prefix>_<id>` with the id lower-cased and every character outside
 * [a-z0-9] turned into "_". A name longer than 54 bytes is cut to 54 and ends in "_" plus 8 hex
 * characters of the mapped id's SHA-256, so it stays stable and two long ids that share a beginning
 * differ. Every shortened name is 63 bytes and every name kept as it is at most 54, so a kept name can
 * never equal another id's shortened one. The prefix is a lower-case identifier of at most 52 bytes
 * that is not `pg` and does not start with pg_, because every name it gives would start with pg_, which
 * Postgres reserves for schema names. Ids that differ only in case or in the characters replaced share a
 * schema; ids must be unique after that mapping.
 */
export function schemaNameFor(prefix: string, id: string): string {
  checkUnreserved(prefix, "a plane prefix", MAX_PREFIX_BYTES);
  if (id === "") throw new InvariantError("a plane id may not be empty");
  const mapped = id.toLowerCase().replace(/[^a-z0-9]/g, "_");
  const name = `${prefix}_${mapped}`;
  if (name.startsWith("pg_")) {
    throw new InvariantError(
      `a plane prefix "${prefix}" gives schema names starting with pg_, which Postgres reserves: choose another prefix`,
    );
  }
  if (name.length <= MAX_PLAIN_BYTES) return name;
  const hash = createHash("sha256")
    .update(mapped, "utf8")
    .digest("hex")
    .slice(0, HASH_SUFFIX_LENGTH - 1);
  return `${name.slice(0, MAX_PLAIN_BYTES)}_${hash}`;
}

/**
 * CREATE SCHEMA IF NOT EXISTS, tolerant of a concurrent creator: the existence check and the insert
 * are not atomic, so a racing creator fails with 23505 (or 42P06), which means the schema exists.
 */
export async function ensureSchema(q: Queryable, schema: string): Promise<void> {
  const quoted = `"${checkUnreserved(schema, "a schema name")}"`;
  try {
    await q.query(`create schema if not exists ${quoted}`);
  } catch (e) {
    if (!isDuplicateSchema(e)) throw e;
  }
}

export interface PlaneOptions {
  /**
   * The owner's pool, on a direct or session-pooled URL. Each call checks out its own connection, so
   * concurrent calls for one schema queue on its lock and exactly one applies.
   */
  admin: Pool;
  schema: string;
  /** The appliers of one plane; their ledgers usually live in the schema itself. */
  appliers(schema: string): readonly Applier[];
  lockWaitMs: number;
  lockTimeout: string;
  statementTimeout: string;
  clock: Clock;
  logger?: Logger;
}

/**
 * Creates the plane's schema if needed, then migrates it under `lockKeyFor(schema)` on one checked-out
 * connection whose search_path is pinned to the schema for the run, so unqualified names in the
 * migrations land in it. The connection is returned with its search_path restored, or destroyed when
 * the run left it in an unknown state.
 */
export async function openPlane(o: PlaneOptions): Promise<MigrateResult> {
  checkUnreserved(o.schema, "a schema name");
  const logger = (o.logger ?? noopLogger).child({ schema: o.schema });
  // Checked before any query: a bug in the options throws, whether or not the database answers.
  const options: RunOptions = {
    lockKey: lockKeyFor(o.schema),
    appliers: o.appliers(o.schema),
    lockWaitMs: o.lockWaitMs,
    lockTimeout: o.lockTimeout,
    statementTimeout: o.statementTimeout,
    clock: o.clock,
    logger,
  };
  checkRunOptions(options);
  try {
    await ensureSchema(o.admin, o.schema);
  } catch (e) {
    logger.error("pg.plane.ensure_failed", { err: e });
    return connectionFailed(e);
  }
  let client: PoolClient;
  try {
    client = await o.admin.connect();
  } catch (e) {
    logger.error("pg.plane.connect_failed", { err: e });
    return connectionFailed(e);
  }
  let clean = false;
  try {
    const { rows } = await client.query<{ path: string }>(
      "select current_setting('search_path') as path",
    );
    const previous = rows[0]?.path;
    if (previous === undefined) throw new InvariantError("current_setting returned no row");
    await client.query("select set_config('search_path', $1, false)", [`"${o.schema}"`]);
    const run = await runOnClient(client, options);
    const restored = await attemptQuietly(() =>
      client.query("select set_config('search_path', $1, false)", [previous]),
    );
    clean = run.clean && restored;
    return run.result;
  } catch (e) {
    if (isInvariantError(e)) throw e;
    logger.error("pg.plane.failed", { err: e });
    return connectionFailed(e);
  } finally {
    client.release(clean ? undefined : true);
  }
}
