// Work on the server through short-lived admin connections to its maintenance database: create, clone and
// drop databases, check settings and the connection budget. Never a connection to the database being
// created, cloned or dropped.
import { type Clock, errorCode, sleep } from "@keel-kit/base";
import { currentSetting, type Queryable, quoteIdentifier } from "@keel-kit/pg-kit";
import { InvariantError } from "@keel-kit/result";
import { Client } from "pg";

function parseUrl(url: string): URL {
  try {
    return new URL(url);
  } catch {
    throw new InvariantError(
      "the admin URL is not a URL; for a socket give the directory as ?host= (postgres:///db?host=/tmp)",
    );
  }
}

/**
 * `url` with its database replaced by `database`, where pg reads it: the path, or `?db=` of a `socket:`
 * URL. A `?database=` in the query is dropped, so nothing else can name another database.
 */
export function databaseUrl(url: string, database: string): string {
  const u = parseUrl(url);
  u.searchParams.delete("database");
  if (u.protocol === "socket:") u.searchParams.set("db", database);
  else u.pathname = `/${encodeURIComponent(database)}`;
  return u.toString();
}

/**
 * `url` with its user and password replaced, where pg reads them. pg lets `?user=` and `?password=` win over
 * the userinfo, and a URL without a host (a socket in `?host=`, or `socket:`) can carry no userinfo, so:
 * with a host, the userinfo is set and those query parameters are dropped; without one, they are set.
 */
export function urlWithUser(url: string, user: string, password: string): string {
  const u = parseUrl(url);
  u.searchParams.delete("user");
  u.searchParams.delete("password");
  if (u.host !== "" && u.protocol !== "socket:") {
    u.username = encodeURIComponent(user);
    u.password = encodeURIComponent(password);
  } else {
    u.searchParams.set("user", user);
    u.searchParams.set("password", password);
  }
  return u.toString();
}

/** One client for the length of `fn`; its errors are swallowed once `fn` is done (a forced drop kills it). */
export async function withClient<T>(url: string, fn: (c: Client) => Promise<T>): Promise<T> {
  const client = new Client({ connectionString: url, connectionTimeoutMillis: 10_000 });
  client.on("error", () => {});
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end().catch(() => {});
  }
}

/** How long a clone waits while another session holds the template (55006). An estimate. */
const CLONE_WAIT_MS = 10_000;
const CLONE_POLL_MS = 50;

/**
 * CREATE DATABASE, as a clone of `template` when given. Postgres refuses to clone a database anyone is
 * connected to (55006); a concurrent run reading the template's seed rows is such a session, so the clone
 * is retried for up to 10 s.
 */
export async function createDatabase(
  admin: Queryable,
  name: string,
  o: { template?: string; clock: Clock },
): Promise<void> {
  const text = `CREATE DATABASE ${quoteIdentifier(name, "a database name")}${
    o.template === undefined ? "" : ` TEMPLATE ${quoteIdentifier(o.template, "a template name")}`
  }`;
  const deadline = o.clock.now() + CLONE_WAIT_MS;
  for (;;) {
    try {
      await admin.query(text);
      return;
    } catch (e) {
      if (errorCode(e) !== "55006" || o.clock.now() >= deadline) throw e;
      await sleep(CLONE_POLL_MS, { clock: o.clock });
    }
  }
}

export async function dropDatabase(
  admin: Queryable,
  name: string,
  o: { force: boolean },
): Promise<void> {
  await admin.query(
    `DROP DATABASE IF EXISTS ${quoteIdentifier(name, "a database name")}${o.force ? " WITH (FORCE)" : ""}`,
  );
}

/** Databases whose name starts with `prefix` (compared as text, so `_` is no wildcard), with their comments. */
export async function listDatabases(
  admin: Queryable,
  prefix: string,
): Promise<{ name: string; comment: string | null }[]> {
  const { rows } = await admin.query<{ name: string; comment: string | null }>(
    `select datname as name, shobj_description(oid, 'pg_database') as comment
       from pg_database where starts_with(datname, $1) order by datname`,
    [prefix],
  );
  return rows;
}

/** Whether any session is connected to `database`. */
export async function hasSessions(admin: Queryable, database: string): Promise<boolean> {
  const { rows } = await admin.query("select 1 from pg_stat_activity where datname = $1 limit 1", [
    database,
  ]);
  return rows.length > 0;
}

/** Connections the harness itself opens at once besides the test pools: admin, template and reset clients. */
export const HARNESS_CONNECTIONS = 5;

export interface ConnectionLimits {
  maxConnections: number;
  superuserReserved: number;
  reserved: number;
}

/** The connections the tests need: every worker's pool at its maximum, plus the harness's own. */
export function connectionsNeeded(b: { workers: number; poolMax: number }): number {
  for (const [k, v] of Object.entries(b)) {
    if (!(Number.isInteger(v) && v > 0)) {
      throw new InvariantError(`maxConnectionsBudget.${k} is a whole number above 0`);
    }
  }
  return b.workers * b.poolMax + HARNESS_CONNECTIONS;
}

/** The max_connections a harness-started server gets for a budget: room for it and every reserve. */
export function maxConnectionsFor(need: number): number {
  return Math.max(100, need + 3 + 10);
}

/** A sentence naming the shortfall, or undefined when the budget fits what non-superusers may open. */
export function budgetProblem(need: number, l: ConnectionLimits): string | undefined {
  const available = l.maxConnections - l.superuserReserved - l.reserved;
  if (need <= available) return undefined;
  return (
    `the connection budget needs ${need} connections (workers x poolMax + ${HARNESS_CONNECTIONS}) ` +
    `but the server allows ${available} (max_connections ${l.maxConnections} minus reserved slots): ` +
    "lower workers or poolMax, or raise max_connections"
  );
}

export async function connectionLimits(q: Queryable): Promise<ConnectionLimits> {
  const { rows } = await q.query<{ name: string; setting: string }>(
    `select name, setting from pg_settings
      where name in ('max_connections', 'superuser_reserved_connections', 'reserved_connections')`,
  );
  const get = (n: string): number => Number(rows.find((r) => r.name === n)?.setting ?? "0");
  return {
    maxConnections: get("max_connections"),
    superuserReserved: get("superuser_reserved_connections"),
    reserved: get("reserved_connections"),
  };
}

/**
 * The settings whose current value differs from the one asked for, as `name: wanted <w>, found <f>`, or
 * `name: unknown or unset`. Values are compared as SHOW prints them, ignoring case, so give them in that form
 * (`off`, `128MB`). Read with pg-kit's currentSetting.
 */
export async function settingMismatches(
  q: Queryable,
  wanted: Readonly<Record<string, string>>,
): Promise<string[]> {
  const out: string[] = [];
  for (const [name, value] of Object.entries(wanted)) {
    const found = await currentSetting(q, name);
    if (found === undefined) {
      out.push(`${name}: unknown or unset`);
      continue;
    }
    if (found.toLowerCase() !== value.toLowerCase()) {
      out.push(`${name}: wanted ${value}, found ${found}`);
    }
  }
  return out;
}
