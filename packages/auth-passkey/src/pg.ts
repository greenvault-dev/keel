import type { Queryable } from "@keel-kit/pg-kit";
import { defineMigration, type Migration } from "@keel-kit/pg-kit/migrate";
import { invariant } from "@keel-kit/result";
import type { PasskeyStore } from "./index.ts";
import { ddl, sqlStore } from "./storage.ts";

export type PgScope = <T>(fn: (q: Queryable) => Promise<T>) => Promise<T>;
function prefix(schema = "public"): string {
  invariant(/^[a-z_][a-z0-9_]{0,62}$/.test(schema), "invalid auth schema");
  return '"' + schema + '".';
}
export function passkeyPgMigrations(schema = "public"): readonly Migration[] {
  return [defineMigration({ id: "0002_passkeys", sql: ddl(prefix(schema)) })];
}
export function pgPasskeyStore(
  db: Queryable,
  o: { schema?: string; run?: PgScope } = {},
): PasskeyStore {
  return sqlStore(prefix(o.schema), (sql, args) => {
    let index = 0;
    const statement = sql.replaceAll("?", () => "$" + String(++index));
    const execute = async (q: Queryable) => (await q.query(statement, args)).rows;
    return o.run ? o.run(execute) : execute(db);
  });
}
