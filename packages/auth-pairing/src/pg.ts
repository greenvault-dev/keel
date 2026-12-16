import { type PgScope, pgRecordQuery } from "@keel-kit/auth/pg";
import { type Queryable, quoteIdentifier } from "@keel-kit/pg-kit";
import { defineMigration, type Migration } from "@keel-kit/pg-kit/migrate";
import { ddl, type PairingStores, sqlStores } from "./storage.ts";

const prefix = (schema = "public") => quoteIdentifier(schema, "pairing schema") + ".";
export function pairingPgMigrations(schema = "public"): readonly Migration[] {
  return [defineMigration({ id: "0003_pairing", sql: ddl(prefix(schema)) })];
}
export function pgPairingStores(
  db: Queryable,
  o: { schema?: string; run?: PgScope } = {},
): PairingStores {
  return sqlStores(prefix(o.schema), pgRecordQuery(db, o));
}
