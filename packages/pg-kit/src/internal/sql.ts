// Helpers shared by the entries of this package. Nothing here is exported from a public subpath.
import { InvariantError } from "@keel-kit/result";

/** A lower-case SQL identifier that needs no quoting: what pg-kit accepts for every name it interpolates. */
const IDENTIFIER = /^[a-z_][a-z0-9_]*$/;

/** Postgres truncates identifiers longer than this many bytes (NAMEDATALEN - 1). */
export const MAX_IDENTIFIER_BYTES = 63;

/**
 * Checks a name that pg-kit interpolates into SQL (schemas, roles, tables): lower-case letters, digits
 * and underscores, not starting with a digit, at most 63 bytes. Anything else is a bug.
 */
export function checkIdentifier(name: string, what: string): string {
  if (!IDENTIFIER.test(name) || name.length > MAX_IDENTIFIER_BYTES) {
    throw new InvariantError(
      `${what} must match ${String(IDENTIFIER)} and be at most ${MAX_IDENTIFIER_BYTES} bytes`,
    );
  }
  return name;
}

/** Quotes a checked identifier. */
export function quoteIdentifier(name: string, what: string): string {
  return `"${checkIdentifier(name, what)}"`;
}

/** A table name, optionally schema-qualified ("schema.table"), as checked parts. */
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

/** The SQLSTATE of a pg error, or undefined for anything else. */
export function sqlState(e: unknown): string | undefined {
  if (typeof e !== "object" || e === null) return undefined;
  const code: unknown = Reflect.get(e, "code");
  return typeof code === "string" ? code : undefined;
}

/** 23505 (two creators raced on pg_namespace) or 42P06 (duplicate_schema): the schema exists. */
export function isDuplicateSchema(e: unknown): boolean {
  const code = sqlState(e);
  return code === "23505" || code === "42P06";
}

/** A one-line description of a thrown value: "<SQLSTATE>: <message>" for a pg error. */
export function errorText(e: unknown): string {
  const message = e instanceof Error ? e.message : String(e);
  const code = sqlState(e);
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
