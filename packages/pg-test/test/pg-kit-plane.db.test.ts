// pg-kit's planes on a real server: ten concurrent opens give one apply, the search_path comes back,
// shortened schema names are accepted as written, the CREATE SCHEMA race, and INVALID indexes named with
// their schema under a pinned search_path.
import { defineMigration, invalidIndexes, ledgerApplier } from "@keel-kit/pg-kit/migrate";
import { ensureSchema, openPlane, schemaNameFor } from "@keel-kit/pg-kit/plane";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { barrier, type TestDatabase, testDatabase } from "../src/index.ts";
import { fastClock, unique, withDb } from "./support.ts";

let db: TestDatabase;

beforeAll(async () => {
  db = await testDatabase({ reset: { schemas: { prefix: "t_" }, reseed: true } });
});
afterAll(async () => {
  await db.close();
});

describe("openPlane", () => {
  // The waiters take pg-kit's plane lock one after another, each polling it on the clock: a clock that
  // runs twenty times faster keeps ten callers quick without changing what they do.
  it("gives one apply for ten concurrent calls and restores each connection's search_path", async () => {
    const callers = 10;
    const pool = db.pool({ max: callers });
    const schema = `t_plane_${unique()}`;
    const b = barrier(callers);
    const open = async () => {
      await b.arrive();
      return openPlane({
        admin: pool,
        schema,
        appliers: (s) => [
          ledgerApplier({
            migrations: [defineMigration({ id: "p1", sql: "create table note (id int)" })],
            ledger: `${s}.ledger`,
          }),
        ],
        lockWaitMs: 60_000,
        lockTimeout: "2s",
        statementTimeout: "5s",
        clock: fastClock(20),
      });
    };
    const results = await Promise.all(Array.from({ length: callers }, open));
    expect(results.filter((r) => r.status === "applied")).toEqual([
      { status: "applied", ids: ["p1"] },
    ]);
    expect(results.filter((r) => r.status === "current")).toHaveLength(callers - 1);
    const clients = await Promise.all(Array.from({ length: callers }, () => pool.connect()));
    const paths = await Promise.all(
      clients.map(
        async (c) => (await c.query("select current_setting('search_path') as p")).rows[0],
      ),
    );
    for (const c of clients) c.release();
    expect(new Set(paths.map((p: { p: string }) => p.p))).toEqual(new Set(['"$user", public']));
    const note = await withDb(db.url, (c) =>
      c.query("select to_regclass($1)::text as t", [`${schema}.note`]),
    );
    expect(note.rows).toEqual([{ t: `${schema}.note` }]);
  });
});

describe("schema names", () => {
  it("creates a shortened name exactly as schemaNameFor gives it, the same every time", async () => {
    const id = "Tenant-With-A-Very-Long-Identifier-".repeat(4);
    const name = schemaNameFor("t_pl", id);
    expect(name).toBe(schemaNameFor("t_pl", id));
    expect(Buffer.byteLength(name)).toBe(63);
    const pool = db.pool({ max: 1 });
    await ensureSchema(pool, name);
    const { rows } = await pool.query("select nspname from pg_namespace where nspname = $1", [
      name,
    ]);
    expect(rows).toEqual([{ nspname: name }]);
  });

  it("counts the CREATE SCHEMA race as success for every concurrent caller", async () => {
    const pool = db.pool({ max: 8 });
    const schema = `t_race_${unique()}`;
    const b = barrier(8);
    const results = await Promise.allSettled(
      Array.from({ length: 8 }, async () => {
        await b.arrive();
        await ensureSchema(pool, schema);
      }),
    );
    expect(results.map((r) => r.status)).toEqual(Array(8).fill("fulfilled"));
  });
});

describe("invalidIndexes", () => {
  it("names a plane's INVALID index with its schema under the plane's pinned search_path", async () => {
    const schema = `t_inv_${unique()}`;
    await withDb(db.url, (c) =>
      c.query(
        `create schema ${schema}; create table ${schema}.d (v int); insert into ${schema}.d values (1), (1)`,
      ),
    );
    const pool = db.pool({ searchPath: [schema], max: 1 });
    await pool.query("create unique index concurrently d_v on d (v)").catch(() => {});
    expect(await invalidIndexes(pool)).toEqual([`${schema}.d_v`]);
    await pool.query("create index valid_one on d (v)");
    await pool.query(`drop index ${(await invalidIndexes(pool))[0] ?? ""}`);
    expect(await invalidIndexes(pool)).toEqual([]);
  });

  it("quotes a mixed-case schema name, and the reported name drops the index as written", async () => {
    const schema = `T_Mixed_${unique()}`;
    await withDb(db.url, async (c) => {
      try {
        await c.query(
          `create schema "${schema}"; create table "${schema}".d (v int); insert into "${schema}".d values (1), (1)`,
        );
        await c.query(`create unique index concurrently d_v on "${schema}".d (v)`).catch(() => {});
        const reported = await invalidIndexes(c);
        expect(reported).toEqual([`"${schema}".d_v`]);
        await c.query(`drop index ${reported[0] ?? ""}`);
        expect(await invalidIndexes(c)).toEqual([]);
      } finally {
        await c.query(`drop schema if exists "${schema}" cascade`);
      }
    });
  });
});
