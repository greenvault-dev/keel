import { defineFailures, type FailureOf, type Failures } from "@keel-kit/result";
import { z } from "zod";

/**
 * The one failure set of sqlite-kit.
 * - `unusable`: the database at `path` cannot be opened or set up; `code` is the SQLite primary result code
 *   name (`SQLITE_CANTOPEN`, `SQLITE_NOTADB`, `SQLITE_READONLY`) or `not_wal` when the journal stays out of WAL.
 * - `too_new`: the database is at version `at`, beyond the highest migration id `known`; nothing was touched.
 * - `migration_failed`: migration `id` threw `error`; its changes and its version bump were rolled back.
 * - `frozen`: the write gate is frozen.
 */
export const SqliteFailures: Failures<{
  unusable: { path: string; code: string };
  too_new: { at: number; known: number };
  migration_failed: { id: number; error: string };
  frozen: {};
}> = defineFailures({
  unusable: z.object({ path: z.string(), code: z.string() }),
  too_new: z.object({ at: z.number(), known: z.number() }),
  migration_failed: z.object({ id: z.number(), error: z.string() }),
  frozen: z.object({}),
});
export type SqliteFailure = FailureOf<typeof SqliteFailures>;

/** SQLite's primary result codes, indexed by number (code 0 is SQLITE_OK). */
export const SQLITE_CODES = [
  "SQLITE_OK",
  "SQLITE_ERROR",
  "SQLITE_INTERNAL",
  "SQLITE_PERM",
  "SQLITE_ABORT",
  "SQLITE_BUSY",
  "SQLITE_LOCKED",
  "SQLITE_NOMEM",
  "SQLITE_READONLY",
  "SQLITE_INTERRUPT",
  "SQLITE_IOERR",
  "SQLITE_CORRUPT",
  "SQLITE_NOTFOUND",
  "SQLITE_FULL",
  "SQLITE_CANTOPEN",
  "SQLITE_PROTOCOL",
  "SQLITE_EMPTY",
  "SQLITE_SCHEMA",
  "SQLITE_TOOBIG",
  "SQLITE_CONSTRAINT",
  "SQLITE_MISMATCH",
  "SQLITE_MISUSE",
  "SQLITE_NOLFS",
  "SQLITE_AUTH",
  "SQLITE_FORMAT",
  "SQLITE_RANGE",
  "SQLITE_NOTADB",
  "SQLITE_NOTICE",
  "SQLITE_WARNING",
] as const;
export type SqliteCode = (typeof SQLITE_CODES)[number];

/**
 * The primary result code name of an error thrown by node:sqlite (which carries the extended code number as
 * `errcode`), or `undefined` for anything else.
 */
export function sqliteCodeOf(error: unknown): SqliteCode | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const errcode: unknown = Reflect.get(error, "errcode");
  if (typeof errcode !== "number" || !Number.isInteger(errcode)) return undefined;
  return SQLITE_CODES[errcode & 0xff];
}

/** The message of a thrown value, for a failure payload. */
export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
