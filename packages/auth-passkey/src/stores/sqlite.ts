import type { DatabaseSync } from "node:sqlite";
import type { SqliteMigration } from "@keel-kit/sqlite-kit";
import type { PasskeyStore } from "../index.ts";
import { ddl, sqlStore } from "../storage.ts";
export const passkeySqliteMigrations: readonly SqliteMigration[] = [
  { id: 2, name: "passkeys", up: ddl("") },
];
export function sqlitePasskeyStore(db: DatabaseSync): PasskeyStore {
  return sqlStore("", async (sql, args) => db.prepare(sql).all(...args));
}
