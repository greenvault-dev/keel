// The app-chosen names of one log's tables and channel, checked once and turned into the quoted SQL
// fragments every statement of this package uses, and the checks on what a caller passes in: scopes,
// keys, producer ids, bodies and numbers. Names are never interpolated unchecked or unquoted.
import { checkIdentifier, quoteIdentifier } from "@keel-kit/pg-kit";
import { InvariantError } from "@keel-kit/result";

/** The tables and the notification channel of one log, all chosen by the app. */
export interface PgLogNames {
  schema: string;
  entries: string;
  heads: string;
  producers: string;
  channel: string;
}

/**
 * Checked names: the schema and the schema-qualified tables quoted for SQL, the bare channel (bound as
 * a parameter of pg_notify) and the bare names, from which `derived` builds quoted index and policy names.
 */
export interface LogTables {
  readonly schema: string;
  readonly heads: string;
  readonly entries: string;
  readonly producers: string;
  readonly channel: string;
  readonly names: PgLogNames;
  /** A name derived from a table's bare name (an index or a policy), quoted. */
  derived(table: string, suffix: string): string;
}

/** Index names append "_scope_key" and "_scope_pos" (10 bytes) to the entries table's name. */
const ENTRIES_MAX = 53;
/** Policy names append "_scope" (6 bytes) to each table's name. */
const TABLE_MAX = 57;

/**
 * Checks every name with pg-kit's identifier rule (lower-case ASCII, digits, underscores, short enough
 * for the names derived from it) and returns the quoted, qualified forms, so a reserved word such as
 * `user` or `order` works as a name. A bad name is a bug: InvariantError.
 */
export function logTables(n: PgLogNames): LogTables {
  const schema = checkIdentifier(n.schema, "PgLogNames.schema");
  const entries = checkIdentifier(n.entries, "PgLogNames.entries", ENTRIES_MAX);
  const heads = checkIdentifier(n.heads, "PgLogNames.heads", TABLE_MAX);
  const producers = checkIdentifier(n.producers, "PgLogNames.producers", TABLE_MAX);
  const channel = checkIdentifier(n.channel, "PgLogNames.channel");
  if (new Set([entries, heads, producers]).size !== 3) {
    throw new InvariantError("PgLogNames names three different tables");
  }
  const s = quoteIdentifier(schema, "PgLogNames.schema");
  const table = (name: string, what: string): string => `${s}.${quoteIdentifier(name, what)}`;
  return {
    schema: s,
    heads: table(heads, "PgLogNames.heads"),
    entries: table(entries, "PgLogNames.entries"),
    producers: table(producers, "PgLogNames.producers"),
    channel,
    names: { schema, entries, heads, producers, channel },
    derived: (name, suffix) => quoteIdentifier(`${name}${suffix}`, "a derived name"),
  };
}

/**
 * The most UTF-8 bytes of a scope, a key or a producer id. Each is a column of a btree index: the
 * heads key (scope), the entries keys (scope, seq) and (scope, key), and the producers key (scope,
 * producer). Postgres refuses an index row over 2704 bytes; two of these together stay below it. The
 * bound also keeps every notification payload under Postgres's 8000 bytes, escapes included.
 */
export const MAX_NAME_BYTES = 1024;

/** Whether Postgres text and jsonb can hold the string: no U+0000 and no lone surrogate. */
function storable(s: string): boolean {
  return s.isWellFormed() && !s.includes("\u0000");
}

/**
 * Checks a scope, a key or a producer id: a non-empty string of at most MAX_NAME_BYTES bytes in UTF-8,
 * without U+0000 or a lone surrogate. Anything else is a bug: InvariantError.
 */
export function checkName(value: string, what: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new InvariantError(`${what} is a non-empty string`);
  }
  if (!storable(value)) {
    throw new InvariantError(`${what} may not hold U+0000 or a lone surrogate`);
  }
  if (Buffer.byteLength(value, "utf8") > MAX_NAME_BYTES) {
    throw new InvariantError(`${what} is at most ${MAX_NAME_BYTES} bytes in UTF-8`);
  }
  return value;
}

/** checkName for a scope. */
export function checkScope(scope: string): string {
  return checkName(scope, "a scope");
}

/**
 * Checks that every string in a body, and every property name, is one jsonb can hold: no U+0000 and
 * no lone surrogate. Anything else is a bug: InvariantError.
 */
export function checkBody(body: unknown): void {
  const walk = (v: unknown): void => {
    if (typeof v === "string") {
      if (!storable(v)) {
        throw new InvariantError("a body string may not hold U+0000 or a lone surrogate");
      }
    } else if (Array.isArray(v)) {
      for (const item of v) walk(item);
    } else if (typeof v === "object" && v !== null) {
      for (const [k, item] of Object.entries(v)) {
        walk(k);
        walk(item);
      }
    }
  };
  walk(body);
}

/** A seq or pos bound, bound as a bigint: a safe integer. Anything else is a bug: InvariantError. */
export function checkWhole(n: number, what: string): number {
  if (!Number.isSafeInteger(n)) throw new InvariantError(`${what} ${n} is not a whole number`);
  return n;
}

/** A time in epoch ms or a duration: a finite number. Anything else is a bug: InvariantError. */
export function checkFinite(n: number, what: string): number {
  if (typeof n !== "number" || !Number.isFinite(n)) {
    throw new InvariantError(`${what} ${n} is not a finite number`);
  }
  return n;
}
