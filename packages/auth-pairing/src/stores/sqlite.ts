import type { DatabaseSync } from "node:sqlite";
import { sqliteRecordQuery } from "@keel-kit/auth/stores/sqlite";
import type { Clock } from "@keel-kit/base";
import type { SqliteMigration } from "@keel-kit/sqlite-kit";
import { ddl, type PairingStores, sqlStores } from "../storage.ts";
export const pairingSqliteMigrations: readonly SqliteMigration[] = [
  { id: 3, name: "pairing", up: ddl("") },
];
export function sqlitePairingStores(db: DatabaseSync, clock?: Clock): PairingStores {
  return sqlStores("", sqliteRecordQuery(db, clock));
}
