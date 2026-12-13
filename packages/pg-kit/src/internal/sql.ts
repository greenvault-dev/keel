// Helpers shared by the entries of this package. The identifier checks and errorText are exported
// from the root, so packages that interpolate app-given names apply pg-kit's rules, not a copy.
import { errorCode } from "@keel-kit/base";
import { InvariantError } from "@keel-kit/result";

/** A lower-case SQL identifier that needs no quoting: what pg-kit accepts for every name it interpolates. */
const IDENTIFIER = /^[a-z_][a-z0-9_]*$/;

/** Postgres truncates identifiers longer than this many bytes (NAMEDATALEN - 1). */
export const MAX_IDENTIFIER_BYTES = 63;

/**
 * Checks a name that is interpolated into SQL (schemas, roles, tables, channels): lower-case ASCII
 * letters, digits and underscores, not starting with a digit, at most maxBytes (63, or fewer when the
 * caller appends to the name). Anything else is a bug and throws InvariantError, whose message names
 * `what` and the rule but never the rejected text. Returns the name unchanged.
 */
export function checkIdentifier(
  name: string,
  what: string,
  maxBytes: number = MAX_IDENTIFIER_BYTES,
): string {
  if (!(Number.isInteger(maxBytes) && maxBytes >= 1 && maxBytes <= MAX_IDENTIFIER_BYTES)) {
    throw new InvariantError(`maxBytes is a whole number from 1 to ${MAX_IDENTIFIER_BYTES}`);
  }
  // The pattern is ASCII-only, so length in UTF-16 units is the length in bytes.
  if (!IDENTIFIER.test(name) || name.length > maxBytes) {
    throw new InvariantError(
      `${what} must match ${String(IDENTIFIER)} and be at most ${maxBytes} bytes`,
    );
  }
  return name;
}

/**
 * A checked identifier that does not start with `pg_`: Postgres reserves that prefix for role and
 * schema names and refuses to create one (42939), so such a name is a bug, caught before any query.
 */
export function checkUnreserved(
  name: string,
  what: string,
  maxBytes: number = MAX_IDENTIFIER_BYTES,
): string {
  checkIdentifier(name, what, maxBytes);
  if (name.startsWith("pg_")) {
    throw new InvariantError(`${what} may not start with pg_: Postgres reserves those names`);
  }
  return name;
}

/** Checks an identifier as checkIdentifier does and returns it in double quotes. */
export function quoteIdentifier(name: string, what: string): string {
  return `"${checkIdentifier(name, what)}"`;
}

/**
 * A table name, optionally schema-qualified ("schema.table"), as checked parts. More than one dot, an
 * empty part or a part that fails checkIdentifier is a bug.
 */
export function qualifiedName(name: string, what: string): { schema?: string; table: string } {
  const parts = name.split(".");
  if (parts.length === 1) return { table: checkIdentifier(name, what) };
  const [schema, table] = parts;
  if (parts.length !== 2 || schema === undefined || table === undefined) {
    throw new InvariantError(`${what} is "table" or "schema.table"`);
  }
  return { schema: checkIdentifier(schema, what), table: checkIdentifier(table, what) };
}

const INT64_MIN = -(2n ** 63n);
const INT64_MAX = 2n ** 63n - 1n;

/** An advisory-lock key as the text bound to `$n::bigint`; a key outside int64 is a bug. */
export function checkLockKey(key: bigint): string {
  if (key < INT64_MIN || key > INT64_MAX) {
    throw new InvariantError("an advisory lock key is a signed 64-bit integer");
  }
  return key.toString();
}

/** Rolls back whatever transaction the session is in, failed or open; a no-op outside one. */
export function rollbackQuietly(c: { query(text: string): Promise<unknown> }): Promise<boolean> {
  return attemptQuietly(() => c.query("ROLLBACK"));
}

/** 23505 (two creators raced on pg_namespace) or 42P06 (duplicate_schema): the schema exists. */
export function isDuplicateSchema(e: unknown): boolean {
  const code = errorCode(e);
  return code === "23505" || code === "42P06";
}

/** A one-line description of a thrown value: "<SQLSTATE>: <message>" for a pg error. */
export function errorText(e: unknown): string {
  const message = e instanceof Error ? e.message : String(e);
  const code = errorCode(e);
  return code === undefined ? message : `${code}: ${message}`;
}

/** Runs a cleanup statement and swallows its failure, returning whether it worked. */
export async function attemptQuietly(run: () => Promise<unknown>): Promise<boolean> {
  try {
    await run();
    return true;
  } catch {
    return false;
  }
}
