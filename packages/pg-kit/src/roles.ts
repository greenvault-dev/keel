// Roles and grants from one list: ensureRoles creates them in tests and on plain hosts, and the
// manifest carries the same list, without passwords, to an operator that manages roles declaratively.
import { InvariantError } from "@keel-kit/result";
import { escapeLiteral } from "pg";
import { z } from "zod";
import type { Queryable } from "./index.ts";
import { checkUnreserved, quoteIdentifier } from "./internal/sql.ts";

export interface RoleSpec {
  name: string;
  login: boolean;
  /** Read when ensureRoles runs; never written to the manifest. */
  password?: () => Promise<string>;
  /** The name of the secret that holds the password where an operator manages the role. */
  secretName?: string;
  bypassRls?: boolean;
  memberOf?: readonly string[];
  /** -1 (the default) is unlimited. */
  connectionLimit?: number;
}

export interface GrantSpec {
  role: string;
  schema: string;
  /** select: SELECT; rw: SELECT, INSERT, UPDATE, DELETE; all: ALL PRIVILEGES. */
  tables?: "select" | "rw" | "all";
  /** USAGE and SELECT on every sequence. */
  sequences?: boolean;
  /** EXECUTE on every function. */
  functions?: boolean;
  /** The same privileges on objects this role creates in the schema later (ALTER DEFAULT PRIVILEGES). */
  defaultsFrom?: string;
}

function checkRoleName(name: string): string {
  return checkUnreserved(name, "a role name");
}

function checkRole(r: RoleSpec): void {
  checkRoleName(r.name);
  for (const group of r.memberOf ?? []) checkRoleName(group);
  const limit = r.connectionLimit ?? -1;
  if (!(Number.isInteger(limit) && limit >= -1)) {
    throw new InvariantError("connectionLimit is a whole number >= -1");
  }
  if (r.secretName !== undefined && r.secretName === "") {
    throw new InvariantError("secretName may not be empty");
  }
}

function checkUnique(roles: readonly RoleSpec[]): void {
  const seen = new Set<string>();
  for (const r of roles) {
    checkRole(r);
    if (seen.has(r.name)) throw new InvariantError(`role ${r.name} appears twice`);
    seen.add(r.name);
  }
}

/**
 * Every role named in a memberOf is in the list or already in the database. Checked before anything
 * is created, so a list naming a missing role changes nothing: such a list is a bug.
 */
async function checkGroupsExist(admin: Queryable, roles: readonly RoleSpec[]): Promise<void> {
  const listed = new Set(roles.map((r) => r.name));
  const outside = [...new Set(roles.flatMap((r) => r.memberOf ?? []))].filter(
    (g) => !listed.has(g),
  );
  if (outside.length === 0) return;
  const { rows } = await admin.query<{ name: string }>(
    "select rolname::text as name from pg_roles where rolname = any($1::text[])",
    [outside],
  );
  const found = new Set(rows.map((r) => r.name));
  const missing = outside.filter((g) => !found.has(g));
  if (missing.length > 0) {
    throw new InvariantError(
      `memberOf names roles that are neither in the list nor in the database: ${missing.join(", ")}`,
    );
  }
}

interface RoleRow {
  login: boolean;
  bypass_rls: boolean;
  superuser: boolean;
  connection_limit: number;
}

/**
 * Creates each role that is missing and brings an existing one in line with its spec: LOGIN, NOSUPERUSER,
 * BYPASSRLS and the connection limit, then the memberships (added, never removed). A given password
 * is set on every run, so a rotated secret takes effect; it alone does not count as altered. Safe to
 * run again: the second run creates and alters nothing. A memberOf naming a role that is neither in
 * the list nor in the database is a bug, refused before any role is created or altered.
 */
export async function ensureRoles(
  admin: Queryable,
  roles: readonly RoleSpec[],
): Promise<{ created: string[]; altered: string[] }> {
  checkUnique(roles);
  await checkGroupsExist(admin, roles);
  const created: string[] = [];
  const altered = new Set<string>();
  for (const r of roles) {
    const name = quoteIdentifier(r.name, "a role name");
    const wanted = {
      login: r.login,
      bypassRls: r.bypassRls ?? false,
      limit: r.connectionLimit ?? -1,
    };
    const password = r.password === undefined ? undefined : await r.password();
    const passwordClause = password === undefined ? "" : ` PASSWORD ${escapeLiteral(password)}`;
    const { rows } = await admin.query<RoleRow>(
      `select rolcanlogin as login, rolbypassrls as bypass_rls, rolsuper as superuser,
              rolconnlimit as connection_limit from pg_roles where rolname = $1`,
      [r.name],
    );
    const row = rows[0];
    if (row === undefined) {
      await admin.query(
        `CREATE ROLE ${name} ${wanted.login ? "LOGIN" : "NOLOGIN"} NOSUPERUSER` +
          `${wanted.bypassRls ? " BYPASSRLS" : ""} CONNECTION LIMIT ${wanted.limit}${passwordClause}`,
      );
      created.push(r.name);
      continue;
    }
    const changes: string[] = [];
    if (row.login !== wanted.login) changes.push(wanted.login ? "LOGIN" : "NOLOGIN");
    if (row.superuser) changes.push("NOSUPERUSER");
    if (row.bypass_rls !== wanted.bypassRls)
      changes.push(wanted.bypassRls ? "BYPASSRLS" : "NOBYPASSRLS");
    if (row.connection_limit !== wanted.limit) changes.push(`CONNECTION LIMIT ${wanted.limit}`);
    if (changes.length > 0) {
      await admin.query(`ALTER ROLE ${name} ${changes.join(" ")}`);
      altered.add(r.name);
    }
    if (password !== undefined) await admin.query(`ALTER ROLE ${name}${passwordClause}`);
  }
  // Memberships after every role exists, so a role may join one defined later in the list.
  for (const r of roles) {
    for (const group of r.memberOf ?? []) {
      const { rows } = await admin.query<{ member: boolean }>(
        `select exists (select 1 from pg_auth_members m
            join pg_roles g on g.oid = m.roleid join pg_roles u on u.oid = m.member
           where g.rolname = $1 and u.rolname = $2) as member`,
        [group, r.name],
      );
      if (rows[0]?.member === true) continue;
      await admin.query(
        `GRANT ${quoteIdentifier(group, "a role name")} TO ${quoteIdentifier(r.name, "a role name")}`,
      );
      if (!created.includes(r.name)) altered.add(r.name);
    }
  }
  return { created, altered: [...altered] };
}

const TABLE_PRIVILEGES = {
  select: "SELECT",
  rw: "SELECT, INSERT, UPDATE, DELETE",
  all: "ALL PRIVILEGES",
} as const satisfies Record<NonNullable<GrantSpec["tables"]>, string>;

/**
 * Grants each role USAGE on its schema and the privileges asked for on every existing table, sequence
 * and function in it, and with `defaultsFrom` on those that role creates later. Run as the schema's
 * owner, after migrations; granting is idempotent.
 */
export async function applyGrants(owner: Queryable, grants: readonly GrantSpec[]): Promise<void> {
  for (const g of grants) {
    const role = quoteIdentifier(g.role, "a role name");
    const schema = quoteIdentifier(g.schema, "a schema name");
    const creator =
      g.defaultsFrom === undefined ? undefined : quoteIdentifier(g.defaultsFrom, "a role name");
    const both = async (privileges: string, existing: string, future: string): Promise<void> => {
      await owner.query(`GRANT ${privileges} ON ALL ${existing} IN SCHEMA ${schema} TO ${role}`);
      if (creator !== undefined) {
        await owner.query(
          `ALTER DEFAULT PRIVILEGES FOR ROLE ${creator} IN SCHEMA ${schema} GRANT ${privileges} ON ${future} TO ${role}`,
        );
      }
    };
    await owner.query(`GRANT USAGE ON SCHEMA ${schema} TO ${role}`);
    if (g.tables !== undefined) await both(TABLE_PRIVILEGES[g.tables], "TABLES", "TABLES");
    if (g.sequences === true) await both("USAGE, SELECT", "SEQUENCES", "SEQUENCES");
    if (g.functions === true) await both("EXECUTE", "FUNCTIONS", "FUNCTIONS");
  }
}

/** One role as the manifest carries it: every attribute explicit, no password. */
export interface ManifestRole {
  name: string;
  login: boolean;
  bypassRls: boolean;
  memberOf: string[];
  connectionLimit: number;
  secretName?: string;
}

/** The JSON an app's build writes and a deploy step renders to its operator's role list. */
export interface RolesManifest {
  version: 1;
  roles: ManifestRole[];
}

/** Strict: a manifest with any other key, a password included, does not parse. */
export const rolesManifestSchema: z.ZodType<RolesManifest> = z.strictObject({
  version: z.literal(1),
  roles: z.array(
    z.strictObject({
      name: z
        .string()
        .regex(/^[a-z_][a-z0-9_]*$/)
        .max(63),
      login: z.boolean(),
      bypassRls: z.boolean(),
      memberOf: z.array(z.string()),
      connectionLimit: z.number().int().min(-1),
      secretName: z.string().min(1).exactOptional(),
    }),
  ),
});

/** The manifest of a role list. A malformed or duplicated role is a bug. */
export function rolesManifest(roles: readonly RoleSpec[]): RolesManifest {
  checkUnique(roles);
  return {
    version: 1,
    roles: roles.map((r) => ({
      name: r.name,
      login: r.login,
      bypassRls: r.bypassRls ?? false,
      memberOf: [...(r.memberOf ?? [])],
      connectionLimit: r.connectionLimit ?? -1,
      ...(r.secretName === undefined ? {} : { secretName: r.secretName }),
    })),
  };
}
