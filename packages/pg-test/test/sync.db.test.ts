// locksHeld on a real server: pg_locks is server-wide, so the count is per database, by key or in all.
import { lockKeyFor, quoteIdentifier } from "@keel-kit/pg-kit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { locksHeld, type TestDatabase, testDatabase } from "../src/index.ts";
import { databaseUrl } from "../src/server.ts";
import { adminUrlOf, client, databaseOf, unique, withDb } from "./support.ts";

let db: TestDatabase;

beforeAll(async () => {
  db = await testDatabase({ reset: "none" });
});
afterAll(async () => {
  await db.close();
});

describe("locksHeld", () => {
  it("counts advisory locks in one database only, by key or all of them", async () => {
    const admin = adminUrlOf(db.url);
    const other = `t_locks_${unique()}`;
    const quiet = `t_quiet_${unique()}`;
    await withDb(admin, async (c) => {
      for (const name of [other, quiet])
        await c.query(`create database ${quoteIdentifier(name, "db")}`);
    });
    const key = lockKeyFor(`locks-${unique()}`);
    const second = lockKeyFor(`locks-second-${unique()}`);
    const inClone = await client(db.url);
    const inOther = await client(databaseUrl(admin, other));
    try {
      await inClone.query("select pg_advisory_lock($1::bigint), pg_advisory_lock($2::bigint)", [
        key.toString(),
        second.toString(),
      ]);
      await inOther.query("select pg_advisory_lock($1::bigint)", [key.toString()]);
      const clone = databaseOf(db.url);
      expect(await locksHeld(inClone, { database: clone, lockKey: key })).toBe(1);
      expect(await locksHeld(inClone, { database: other, lockKey: key })).toBe(1);
      expect(await locksHeld(inClone, { database: quiet, lockKey: key })).toBe(0);
      expect(await locksHeld(inClone, { database: clone })).toBe(2);
      expect(await locksHeld(inClone, { database: other })).toBe(1);
      expect(await locksHeld(inClone, { database: quiet })).toBe(0);
    } finally {
      await Promise.all([inClone.end(), inOther.end()]);
      await withDb(admin, async (c) => {
        for (const name of [other, quiet]) {
          await c.query(`drop database ${quoteIdentifier(name, "db")} with (force)`);
        }
      });
    }
  });
});
