// pg-kit's roles on a real server: every runtime-role problem, idempotent ensureRoles, grants with default
// privileges, identifiers the server accepts as written, and errorText of a real error.
import { checkRuntimeRole, errorText, quoteIdentifier, type RoleProblem } from "@keel-kit/pg-kit";
import { applyGrants, ensureRoles, type RoleSpec } from "@keel-kit/pg-kit/roles";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type TestDatabase, testDatabase } from "../src/index.ts";
import { urlWithUser } from "../src/server.ts";
import { APP_ROLE } from "./global-setup.ts";
import { unique, withDb } from "./support.ts";

let db: TestDatabase;
const u = unique();
const role = (name: string) => `keel_pgtest_${u}_${name}`;
const PASSWORD = `pw-${u}`;
const password = () => Promise.resolve(PASSWORD);

const OWNER = role("owner");
const specs: RoleSpec[] = [
  { name: OWNER, login: false },
  { name: role("clean"), login: true, password },
  { name: role("bypass"), login: true, password, bypassRls: true },
  { name: role("owns"), login: true, password },
  { name: role("member"), login: true, password, memberOf: [OWNER] },
  { name: role("creator"), login: false },
  { name: role("reader"), login: true, password },
];

beforeAll(async () => {
  db = await testDatabase({ reset: { schemas: { prefix: "t_" }, reseed: true } });
  await withDb(db.url, async (c) => {
    expect(await ensureRoles(c, specs)).toEqual({ created: specs.map((s) => s.name), altered: [] });
    await c.query(`create schema t_roles_${u}; create table t_roles_${u}.mine (id int)`);
    await c.query(`alter table t_roles_${u}.mine owner to ${role("owns")}`);
  });
});

afterAll(async () => {
  await db.close();
  await withDb(db.url, async (c) => {
    for (const s of specs.toReversed()) {
      await c.query(`drop owned by ${quoteIdentifier(s.name, "role")} cascade`);
    }
    await c.query(`drop schema if exists t_roles_${u} cascade`);
    for (const s of specs.toReversed())
      await c.query(`drop role ${quoteIdentifier(s.name, "role")}`);
  });
});

async function problemsOf(url: string, expected: string): Promise<RoleProblem[]> {
  return withDb(url, async (c) => {
    const r = await checkRuntimeRole(c, { expected, ownerRole: OWNER });
    return r.ok ? [] : r.error.problems.map((p) => p.kind);
  });
}

describe("checkRuntimeRole", () => {
  it("passes a role ensureRoles created with no privileges beyond its own", async () => {
    expect(await problemsOf(urlWithUser(db.url, role("clean"), PASSWORD), role("clean"))).toEqual(
      [],
    );
  });

  it.each<[string, string, RoleProblem[]]>([
    ["another user", "clean", ["wrong_user"]],
    ["a BYPASSRLS role", "bypass", ["bypasses_rls"]],
    ["a role that owns a relation", "owns", ["owns_relations"]],
    ["a member of the owner role", "member", ["member_of_owner"]],
  ])("reports %s", async (_, who, problems) => {
    const expected = who === "clean" ? APP_ROLE : role(who);
    expect(await problemsOf(urlWithUser(db.url, role(who), PASSWORD), expected)).toEqual(problems);
  });

  it("reports a superuser", async () => {
    const user = new URL(db.url).username;
    // The admin also owns the migrated tables, so owns_relations is among them.
    expect(await problemsOf(db.url, user)).toEqual(
      expect.arrayContaining(["superuser", "bypasses_rls", "owns_relations"]),
    );
  });
});

describe("ensureRoles and applyGrants", () => {
  it("creates and alters nothing on a second run", async () => {
    await withDb(db.url, async (c) => {
      expect(await ensureRoles(c, specs)).toEqual({ created: [], altered: [] });
    });
  });

  it("grants on existing tables and, with defaultsFrom, on tables the creator makes later", async () => {
    const schema = `t_grants_${u}`;
    const reader = urlWithUser(db.url, role("reader"), PASSWORD);
    await withDb(db.url, async (c) => {
      await c.query(`create schema ${schema}; create table ${schema}.before (id int)`);
      await c.query(`grant usage, create on schema ${schema} to ${role("creator")}`);
      const grants = [
        { role: role("reader"), schema, tables: "select" as const, defaultsFrom: role("creator") },
      ];
      await applyGrants(c, grants);
      await applyGrants(c, grants);
      await c.query(
        `set role ${role("creator")}; create table ${schema}.later (id int); reset role`,
      );
    });
    await withDb(reader, async (c) => {
      expect((await c.query(`select count(*)::int as n from ${schema}.before`)).rows).toEqual([
        { n: 0 },
      ]);
      expect((await c.query(`select count(*)::int as n from ${schema}.later`)).rows).toEqual([
        { n: 0 },
      ]);
      const denied = await c
        .query(`insert into ${schema}.later values (1)`)
        .catch((e: unknown) => e);
      expect(errorText(denied)).toMatch(/^42501: /);
    });
  });
});

describe("identifiers", () => {
  it("quoteIdentifier output of a 63-byte name is accepted and kept exactly", async () => {
    const name = `t_${"n".repeat(61)}`;
    await withDb(db.url, async (c) => {
      await c.query(`create schema ${quoteIdentifier(name, "schema")}`);
      const { rows } = await c.query("select nspname from pg_namespace where nspname = $1", [name]);
      expect(rows).toEqual([{ nspname: name }]);
    });
  });
});
