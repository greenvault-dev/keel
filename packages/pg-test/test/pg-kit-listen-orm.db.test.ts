// pg-kit's listener and ORM adapters on a real server: every channel LISTENed again after a backend kill,
// and Queryable writes through Drizzle and Kysely rolling back with their transaction.
import { systemClock, systemRandom } from "@keel-kit/base";
import { createListener } from "@keel-kit/pg-kit/listen";
import { fromDrizzle, fromKysely } from "@keel-kit/pg-kit/orm";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Kysely, PostgresDialect } from "kysely";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { type TestDatabase, testDatabase } from "../src/index.ts";
import { unique, withDb } from "./support.ts";

let db: TestDatabase;

beforeAll(async () => {
  db = await testDatabase({ reset: { schemas: { prefix: "t_" }, reseed: true } });
});
afterAll(async () => {
  await db.close();
});

describe("createListener", () => {
  it("LISTENs on every channel again after its backend is killed, and fires onReconnect once", async () => {
    const appName = `t_listen_${unique()}`;
    const listener = createListener({
      directUrl: db.url,
      applicationName: appName,
      backoff: { baseMs: 10, maxMs: 50, jitter: "full" },
      clock: systemClock(),
      random: systemRandom,
      connectTimeoutMs: 2000,
    });
    const got: string[] = [];
    let reconnects = 0;
    listener.listen("t_one", (p) => got.push(`one:${p}`));
    listener.listen("t_two", (p) => got.push(`two:${p}`));
    listener.onReconnect(() => reconnects++);
    await listener.start();
    try {
      await withDb(db.url, async (c) => {
        await c.query("select pg_notify('t_one', 'a'), pg_notify('t_two', 'a')");
        await vi.waitFor(() => expect(got).toEqual(["one:a", "two:a"]), {
          timeout: 2000,
          interval: 10,
        });
        await c.query(
          "select pg_terminate_backend(pid) from pg_stat_activity where application_name = $1",
          [appName],
        );
        await vi.waitFor(() => expect(reconnects).toBe(1), { timeout: 3000, interval: 10 });
        await c.query("select pg_notify('t_one', 'b'), pg_notify('t_two', 'b')");
        await vi.waitFor(() => expect(got.slice(2).toSorted()).toEqual(["one:b", "two:b"]), {
          timeout: 2000,
          interval: 10,
        });
      });
      expect(reconnects).toBe(1);
    } finally {
      await listener.stop();
    }
  });
});

async function table(): Promise<string> {
  const schema = `t_orm_${unique()}`;
  await withDb(db.url, (c) =>
    c.query(`create schema ${schema}; create table ${schema}.t (v text)`),
  );
  return `${schema}.t`;
}

async function count(t: string): Promise<unknown> {
  return withDb(
    db.url,
    async (c) => (await c.query(`select count(*)::int as n from ${t}`)).rows[0],
  );
}

describe("ORM adapters", () => {
  it("fromDrizzle writes inside the transaction and rolls back with it", async () => {
    const t = await table();
    const pool = db.pool({ max: 1 });
    const orm = drizzle({ client: pool });
    const seen = await orm
      .transaction(async (tx) => {
        const q = fromDrizzle(tx, sql);
        await q.query(`insert into ${t} values ($1), ($1)`, ["x"]);
        const inside = (await q.query<{ n: number }>(`select count(*)::int as n from ${t}`))
          .rows[0];
        throw Object.assign(new Error("roll back"), { inside });
      })
      .catch((e: { inside?: unknown }) => e.inside);
    expect(seen).toEqual({ n: 2 });
    expect(await count(t)).toEqual({ n: 0 });
  });

  it("fromKysely writes inside the transaction and rolls back with it", async () => {
    const t = await table();
    const kysely = new Kysely<Record<string, never>>({
      dialect: new PostgresDialect({ pool: db.pool({ max: 1 }) }),
    });
    const seen = await kysely
      .transaction()
      .execute(async (trx) => {
        const q = fromKysely(trx);
        const inserted = await q.query(`insert into ${t} values ($1)`, ["x"]);
        const inside = (await q.query<{ n: number }>(`select count(*)::int as n from ${t}`))
          .rows[0];
        throw Object.assign(new Error("roll back"), { inside, rowCount: inserted.rowCount });
      })
      .catch((e: { inside?: unknown; rowCount?: unknown }) => ({
        inside: e.inside,
        rowCount: e.rowCount,
      }));
    expect(seen).toEqual({ inside: { n: 1 }, rowCount: 1 });
    expect(await count(t)).toEqual({ n: 0 });
  });
});
