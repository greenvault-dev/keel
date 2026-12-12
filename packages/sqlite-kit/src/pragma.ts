// Internal: one pragma read, shared by open, migrate, transaction and snapshot. It lives apart from open.ts so
// the modules that only read pragmas (and ./testing/database through migrate) do not load the logger.
import type { DatabaseSync } from "node:sqlite";

/** Reads one pragma's single value. */
export function pragma(db: DatabaseSync, name: string): unknown {
  const row = db.prepare(`PRAGMA ${name}`).get();
  return row === undefined ? undefined : Object.values(row)[0];
}
