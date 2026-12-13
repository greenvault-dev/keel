// The app-chosen names of one log's tables and channel, checked once and turned into the quoted SQL
// fragments every statement of this package uses. Names are never interpolated unchecked or unquoted.
// What a caller passes in (scopes, keys, producer ids, bodies and bounds) is checked by event-log's own
// rules (checkScope, checkName, checkWrites, checkWhole, checkFinite), which every store shares.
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
