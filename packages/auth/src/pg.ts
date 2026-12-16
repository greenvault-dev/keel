import type { Queryable } from "@keel-kit/pg-kit";
import { defineMigration, type Migration } from "@keel-kit/pg-kit/migrate";
import { invariant } from "@keel-kit/result";
import { type AuthStores, ddl, type Query, sqlStores } from "./storage.ts";

export { AUTH_TABLES } from "./storage.ts";
export type PgScope = <T>(fn: (q: Queryable) => Promise<T>) => Promise<T>;
function prefix(schema = "public"): string {
  invariant(/^[a-z_][a-z0-9_]{0,62}$/.test(schema), "invalid auth schema");
  return '"' + schema + '".';
}
export function authPgMigrations(schema = "public"): readonly Migration[] {
  return [defineMigration({ id: "0001_auth", sql: ddl(prefix(schema)) })];
}
export function pgRecordQuery(db: Queryable, o: { schema?: string; run?: PgScope } = {}): Query {
  return (sql, args) => {
    let index = 0;
    const statement = sql.replaceAll("?", () => "$" + String(++index));
    const execute = async (q: Queryable) => (await q.query(statement, args)).rows;
    return o.run ? o.run(execute) : execute(db);
  };
}
export function pgAuthStores(
  db: Queryable,
  o: { schema?: string; run?: PgScope } = {},
): AuthStores {
  return sqlStores(prefix(o.schema), pgRecordQuery(db, o));
}
