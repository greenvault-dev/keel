// pg-kit's pools and scoped transactions on a real server: settings that never leak across pooled
// connections, snapshot reads, the serializable retry, searchPath, and pools surviving killed backends.
import { createPool, currentSetting, guardPool, withSettings } from "@keel-kit/pg-kit";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { barrier, type TestDatabase, testDatabase } from "../src/index.ts";
import { APP_ROLE } from "./global-setup.ts";
import { unique, withDb } from "./support.ts";

let db: TestDatabase;

beforeAll(async () => {
  db = await testDatabase({ reset: { schemas: { prefix: "t_" }, reseed: true } });
});
afterAll(async () => {
  await db.close();
});

describe("withSettings", () => {
  it("scopes settings to the transaction, so the next borrower of the connection sees none", async () => {
    const pool = db.pool({ role: APP_ROLE, max: 1 });
    const inside = await withSettings(pool, { "app.scope": "scope-a" }, async (tx) => ({
      setting: await currentSetting(tx, "app.scope"),
      items: (await tx.query("select count(*)::int as n from app.item")).rows[0],
    }));
    expect(inside).toEqual({ setting: "scope-a", items: { n: 2 } });
    const after = await pool.query(
      "select current_setting('app.scope', true) as s, count(*)::int as n from app.item",
    );
    expect(after.rows[0]).toMatchObject({ n: 0 });
    expect(["", null]).toContain(after.rows[0].s);
  });

  it("keeps concurrent scopes apart across pooled connections", async () => {
    const pool = db.pool({ max: 2 });
    const b = barrier(2);
    const read = (scope: string) =>
      withSettings(pool, { "app.scope": scope }, async (tx) => {
        await b.arrive();
        return currentSetting(tx, "app.scope");
      });
    expect(await Promise.all([read("one"), read("two")])).toEqual(["one", "two"]);
  });

  it("reads one snapshot, read-only, with snapshot", async () => {
    const pool = db.pool({ max: 2 });
    const table = `t_snap_${unique()}.t`;
    await pool.query(
      `create schema ${table.split(".")[0]}; create table ${table} (id int); insert into ${table} values (1)`,
    );
    const seen = await withSettings(
      pool,
      { "app.scope": "x" },
      async (tx) => {
        const first = (await tx.query(`select count(*)::int as n from ${table}`)).rows[0];
        await pool.query(`insert into ${table} values (2)`);
        const second = (await tx.query(`select count(*)::int as n from ${table}`)).rows[0];
        const write = await tx
          .query(`insert into ${table} values (3)`)
          .catch((e: { code?: string }) => e.code);
        return { first, second, write };
      },
      { snapshot: true },
    ).catch((e: unknown) => e);
    expect(seen).toEqual({ first: { n: 1 }, second: { n: 1 }, write: "25006" });
  });

  it("retries a serialization failure, with both callers held at a barrier after their first read", async () => {
    const pool = db.pool({ max: 2 });
    const table = `t_ser_${unique()}.t`;
    await pool.query(
      `create schema ${table.split(".")[0]}; create table ${table} (k int primary key, v int); insert into ${table} values (1, 0), (2, 0)`,
    );
    const b = barrier(2);
    let attempts = 0;
    const write = (mine: number) => {
      let first = true;
      return withSettings(
        pool,
        { "app.scope": "x" },
        async (tx) => {
          attempts++;
          await tx.query(`select sum(v) from ${table}`);
          if (first) {
            first = false;
            await b.arrive();
          }
          await tx.query(`update ${table} set v = v + 1 where k = $1`, [mine]);
        },
        { serializable: { retries: 3 } },
      );
    };
    await Promise.all([write(1), write(2)]);
    // Two first attempts and at least one retry. A retry that starts before the other caller has committed
    // can meet the same failure again, so the count has a floor and the retry budget as its ceiling.
    expect(attempts).toBeGreaterThanOrEqual(3);
    expect(attempts).toBeLessThanOrEqual(2 + 2 * 3);
    const { rows } = await pool.query(`select k, v from ${table} order by k`);
    expect(rows).toEqual([
      { k: 1, v: 1 },
      { k: 2, v: 1 },
    ]);
  });
});

describe("createPool", () => {
  it("resolves unqualified names through searchPath", async () => {
    const schema = `t_sp_${unique()}`;
    await withDb(db.url, (c) =>
      c.query(
        `create schema ${schema}; create table ${schema}.thing (n int); insert into ${schema}.thing values (7)`,
      ),
    );
    const pool = db.pool({ searchPath: [schema, "public"], max: 1 });
    const { rows } = await pool.query(
      "select n, current_setting('search_path') as path from thing",
    );
    expect(rows).toEqual([{ n: 7, path: `${schema},public` }]);
  });
});

async function killAndRecover(pool: Pool, appName: string): Promise<void> {
  const held = await pool.connect();
  await pool.query("select 1"); // a second, idle connection
  expect(pool.idleCount).toBe(1);
  await withDb(db.url, (c) =>
    c.query("select pg_terminate_backend(pid) from pg_stat_activity where application_name = $1", [
      appName,
    ]),
  );
  await vi.waitFor(() => expect(pool.idleCount).toBe(0), { timeout: 2000, interval: 10 });
  await expect(held.query("select 1")).rejects.toThrow();
  held.release(true);
  expect((await pool.query("select 1 as one")).rows).toEqual([{ one: 1 }]);
}

describe("pools surviving pg_terminate_backend", () => {
  it("guardPool keeps a pool built elsewhere alive through killed idle and checked-out connections", async () => {
    const appName = `t_guard_${unique()}`;
    const pool = guardPool(
      new Pool({ connectionString: db.url, max: 2, application_name: appName }),
    );
    try {
      await killAndRecover(pool, appName);
    } finally {
      await pool.end();
    }
  });

  it("createPool does the same", async () => {
    const appName = `t_create_${unique()}`;
    const pool = createPool({ url: db.url, applicationName: appName, max: 2 });
    try {
      await killAndRecover(pool, appName);
    } finally {
      await pool.end();
    }
  });
});
