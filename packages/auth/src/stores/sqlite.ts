import type { DatabaseSync } from "node:sqlite";
import { type Clock, sleep, systemClock } from "@keel-kit/base";
import type { Result } from "@keel-kit/result";
import {
  type OpenFailure,
  type OpenOptions,
  openDatabase,
  type SqliteMigration,
  sqliteCodeOf,
} from "@keel-kit/sqlite-kit";
import { type AuthStores, ddl, type Query, sqlStores } from "../storage.ts";
export const authSqliteMigrations: readonly SqliteMigration[] = [
  { id: 1, name: "auth", up: ddl("") },
];
export async function openAuthDatabase(
  options: OpenOptions,
  clock: Clock = systemClock(),
): Promise<Result<DatabaseSync, OpenFailure>> {
  for (let attempt = 0; ; attempt++) {
    const opened = openDatabase(options);
    if (opened.ok || opened.error.kind !== "busy" || attempt >= 3) return opened;
    await sleep(25 * 2 ** attempt, { clock });
  }
}
export function sqliteRecordQuery(db: DatabaseSync, clock: Clock = systemClock()): Query {
  return async (sql, args) => {
    for (let attempt = 0; ; attempt++) {
      try {
        return db.prepare(sql).all(...args);
      } catch (error) {
        if (sqliteCodeOf(error) !== "SQLITE_BUSY" || attempt >= 3) throw error;
        await sleep(25 * 2 ** attempt, { clock });
      }
    }
  };
}
export function sqliteAuthStores(db: DatabaseSync, clock: Clock = systemClock()): AuthStores {
  return sqlStores("", sqliteRecordQuery(db, clock));
}
