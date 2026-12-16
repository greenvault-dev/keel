import { invariant } from "@keel-kit/result";
import { z } from "zod";
import type { Account, SessionSummary } from "./model.ts";
import { sessionFields } from "./session-fields.ts";

function recordTable(prefix: string, name: string) {
  invariant(
    /^(?:"[a-z_][a-z0-9_]{0,62}"\.)?$/.test(prefix) && /^[a-z_][a-z0-9_]{0,62}$/.test(name),
    "invalid record table",
  );
  return prefix + name;
}
const text = z.string();
const account: z.ZodType<StoredAccount> = z.object({
  accountId: text,
  identifier: text,
  role: text,
  disabled: z.boolean(),
  passkeyCount: z.int().nonnegative(),
  password: text.nullable(),
  epoch: text,
});
const session: z.ZodType<StoredSession> = z.object({
  ...sessionFields(),
  epoch: text,
  createdAt: z.number(),
  lastUsedAt: z.number(),
  label: text.nullable(),
  expiresAt: z.number().nullable(),
  revoked: z.boolean(),
});
const link: z.ZodType<StoredLink> = z.object({
  identifier: text,
  accountId: text.nullable(),
  epoch: text.nullable(),
  audience: text.nullable(),
  handoff: text.nullable(),
  expiresAt: z.number(),
});
export interface StoredAccount extends Account {
  password: string | null;
  epoch: string;
}
export interface StoredSession extends SessionSummary {
  epoch: string;
  revoked: boolean;
}
export interface StoredLink {
  identifier: string;
  accountId: string | null;
  epoch: string | null;
  audience: string | null;
  handoff: string | null;
  expiresAt: number;
}

/** Immutable keys. revision is an opaque nonce replaced on every successful write. */
export interface Row<T> {
  id: string;
  lookup: string;
  owner: string;
  revision: string;
  value: T;
}
export interface Records<T> {
  get(id: string): Promise<Row<T> | null>;
  find(lookup: string): Promise<Row<T> | null>;
  list(owner?: string): Promise<Row<T>[]>;
  /** Insert if id and lookup are free, or replace the specified revision atomically. */
  put(row: Row<T>, expected?: string): Promise<boolean>;
  remove(id: string, revision: string): Promise<boolean>;
}
export interface AuthStores {
  accounts: Records<StoredAccount>;
  sessions: Records<StoredSession>;
  links: Records<StoredLink>;
}
export const AUTH_TABLES = {
  accounts: "auth_accounts",
  sessions: "auth_sessions",
  links: "auth_links",
} as const;
export type Query = (sql: string, params: string[]) => Promise<unknown[]>;
export function ddl(
  prefix: string,
  tables: readonly string[] = Object.values(AUTH_TABLES),
): string {
  return tables
    .map(
      (table) =>
        `CREATE TABLE ${recordTable(prefix, table)} (id text PRIMARY KEY, lookup text UNIQUE NOT NULL, owner_id text NOT NULL, revision text NOT NULL, payload text NOT NULL);
CREATE INDEX ${table}_owner ON ${recordTable(prefix, table)}(owner_id);`,
    )
    .join("\n");
}
export function recordFactory(
  prefix: string,
  query: Query,
): <T>(name: string, schema: z.ZodType<T>) => Records<T> {
  function records<T>(name: string, schema: z.ZodType<T>): Records<T> {
    const table = recordTable(prefix, name);
    async function select(where: string, args: string[]): Promise<Row<T>[]> {
      const rows = await query(`SELECT * FROM ${table} ${where}`, args);
      return rows.map((raw) => {
        const { id, lookup, owner_id, revision, payload } = z
          .object({ id: text, lookup: text, owner_id: text, revision: text, payload: text })
          .parse(raw);
        return { id, lookup, owner: owner_id, revision, value: schema.parse(JSON.parse(payload)) };
      });
    }
    return {
      async get(id) {
        return (await select("WHERE id = ?", [id]))[0] ?? null;
      },
      async find(lookup) {
        return (await select("WHERE lookup = ?", [lookup]))[0] ?? null;
      },
      list(owner) {
        return owner === undefined ? select("", []) : select("WHERE owner_id = ?", [owner]);
      },
      async put(row, expected) {
        const { id, lookup, owner, revision, value } = row;
        const data = JSON.stringify(schema.parse(value));
        const updated =
          expected === undefined
            ? await query(
                `INSERT INTO ${table} (id,lookup,owner_id,revision,payload) VALUES (?,?,?,?,?) ON CONFLICT DO NOTHING RETURNING id`,
                [id, lookup, owner, revision, data],
              )
            : await query(
                `UPDATE ${table} SET revision = ?, payload = ? WHERE id = ? AND revision = ? AND lookup = ? AND owner_id = ? RETURNING id`,
                [revision, data, id, expected, lookup, owner],
              );
        return updated.length === 1;
      },
      async remove(id, revision) {
        return (
          (
            await query(`DELETE FROM ${table} WHERE id = ? AND revision = ? RETURNING id`, [
              id,
              revision,
            ])
          ).length === 1
        );
      },
    };
  }
  return records;
}
export function sqlStores(prefix: string, query: Query): AuthStores {
  const records = recordFactory(prefix, query);
  return {
    accounts: records(AUTH_TABLES.accounts, account),
    sessions: records(AUTH_TABLES.sessions, session),
    links: records(AUTH_TABLES.links, link),
  };
}
