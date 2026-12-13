// pg-kit's migration runner on a real server: two runners at a barrier, the lock wait, timeouts inside a
// migration, the INVALID index report, drift, and callbackApplier on a given client.
import { systemClock } from "@keel-kit/base";
import { lockKeyFor } from "@keel-kit/pg-kit";
import {
  callbackApplier,
  defineMigration,
  invalidIndexes,
  ledgerApplier,
  type MigrateOptions,
  type Migration,
  runMigrations,
} from "@keel-kit/pg-kit/migrate";
import type { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { barrier, locksHeld, type TestDatabase, testDatabase } from "../src/index.ts";
import { client, databaseOf, unique, withDb } from "./support.ts";

let db: TestDatabase;
const clock = systemClock();

beforeAll(async () => {
  db = await testDatabase({ reset: { schemas: { prefix: "t_" }, reseed: true } });
});
afterAll(async () => {
  await db.close();
});

function migrations(schema: string, extra: Migration[] = []): Migration[] {
  return [
    defineMigration({
      id: "0001_table",
      sql: `create schema if not exists ${schema}; create table ${schema}.x (id int, v int);
            insert into ${schema}.x values (1, 1), (2, 1);`,
    }),
    defineMigration({
      id: "0002_index",
      sql: `-- migrate: no-transaction\ncreate index concurrently x_v on ${schema}.x (v)`,
    }),
    ...extra,
  ];
}

function options(
  schema: string,
  list: Migration[],
  over: Partial<MigrateOptions> = {},
): MigrateOptions {
  return {
    connection: { directUrl: db.url },
    lockKey: lockKeyFor(schema),
    appliers: [ledgerApplier({ migrations: list, ledger: `${schema}.ledger` })],
    lockWaitMs: 5000,
    lockTimeout: "2s",
    statementTimeout: "5s",
    clock,
    ...over,
  };
}

describe("runMigrations", () => {
  it("two runners at a barrier give one applied and one current, with a concurrent index build", async () => {
    const schema = `t_two_${unique()}`;
    const b = barrier(2);
    const run = async () => {
      await b.arrive();
      return runMigrations(options(schema, migrations(schema)));
    };
    const results = await Promise.all([run(), run()]);
    expect(results.map((r) => r.status).toSorted()).toEqual(["applied", "current"]);
    expect(results.find((r) => r.status === "applied")).toEqual({
      status: "applied",
      ids: ["0001_table", "0002_index"],
    });
    const valid = await withDb(db.url, (c) =>
      c.query("select indisvalid from pg_index where indexrelid = $1::regclass", [`${schema}.x_v`]),
    );
    expect(valid.rows).toEqual([{ indisvalid: true }]);
  });

  it("gives up with lock_wait_exceeded while another session holds the lock", async () => {
    const schema = `t_wait_${unique()}`;
    const holder = await client(db.url);
    try {
      await holder.query("select pg_advisory_lock($1::bigint)", [lockKeyFor(schema).toString()]);
      const result = await runMigrations(options(schema, migrations(schema), { lockWaitMs: 0 }));
      expect(result).toEqual({ status: "lock_wait_exceeded" });
      expect(
        await locksHeld(holder, { database: databaseOf(db.url), lockKey: lockKeyFor(schema) }),
      ).toBe(1);
    } finally {
      await holder.end();
    }
  });

  it.each([
    ["lock_timeout", "55P03", { lockTimeout: "100ms" }],
    ["statement_timeout", "57014", { statementTimeout: "100ms" }],
  ])(
    "reports %s inside a migration as failed with the ids applied before it",
    async (_, code, over) => {
      const schema = `t_to_${unique()}`;
      await runMigrations(options(schema, migrations(schema)));
      const blocker = await client(db.url);
      try {
        await blocker.query("begin");
        await blocker.query(`lock table ${schema}.x in access exclusive mode`);
        const slow =
          code === "57014" ? "select pg_sleep(2)" : `alter table ${schema}.x add column z int`;
        const list = migrations(schema, [
          defineMigration({ id: "0003_ok", sql: `create table ${schema}.y (id int)` }),
          defineMigration({ id: "0004_slow", sql: slow }),
        ]);
        if (code === "57014") await blocker.query("rollback");
        const result = await runMigrations(options(schema, list, over));
        expect(result).toMatchObject({
          status: "failed",
          id: "0004_slow",
          applied: ["0003_ok"],
          invalidIndexes: [],
        });
        expect(result.status === "failed" && result.error.startsWith(code)).toBe(true);
      } finally {
        await blocker.query("rollback").catch(() => {});
        await blocker.end();
      }
    },
  );

  it("reports the INVALID index a failed concurrent build leaves, as invalidIndexes reads it", async () => {
    const schema = `t_inv_${unique()}`;
    const list = migrations(schema, [
      defineMigration({
        id: "0003_unique",
        sql: `-- migrate: no-transaction\ncreate unique index concurrently x_v_unique on ${schema}.x (v)`,
      }),
    ]);
    const result = await runMigrations(options(schema, list));
    expect(result).toMatchObject({
      status: "failed",
      id: "0003_unique",
      applied: ["0001_table", "0002_index"],
      invalidIndexes: [`${schema}.x_v_unique`],
    });
    await withDb(db.url, async (c) => {
      expect(result.status === "failed" ? result.invalidIndexes : []).toEqual(
        await invalidIndexes(c),
      );
      await c.query(`drop index ${schema}.x_v_unique`);
      expect(await invalidIndexes(c)).toEqual([]);
    });
  });

  it("stops on drift before applying anything", async () => {
    const schema = `t_drift_${unique()}`;
    await runMigrations(options(schema, migrations(schema)));
    const changed = migrations(schema, [
      defineMigration({ id: "0003_new", sql: `create table ${schema}.never (id int)` }),
    ]);
    changed[0] = defineMigration({ id: "0001_table", sql: `${changed[0]?.sql ?? ""} -- edited` });
    expect(await runMigrations(options(schema, changed))).toEqual({
      status: "drift",
      ids: ["0001_table"],
    });
    const found = await withDb(db.url, (c) =>
      c.query("select to_regclass($1) as t", [`${schema}.never`]),
    );
    expect(found.rows).toEqual([{ t: null }]);
  });
});

async function sessionState(c: Client, key: bigint) {
  const { rows } = await c.query<{ st: string; lt: string; tx: string | null }>(
    `select current_setting('statement_timeout') as st, current_setting('lock_timeout') as lt,
            pg_current_xact_id_if_assigned()::text as tx`,
  );
  return { ...rows[0], locks: await locksHeld(c, { database: databaseOf(db.url), lockKey: key }) };
}

describe("callbackApplier on a given client", () => {
  it("runs under the same lock with the given timeouts and gives the client back as it was", async () => {
    const schema = `t_cb_${unique()}`;
    const key = lockKeyFor(schema);
    const c = await client(db.url);
    try {
      await c.query("set statement_timeout = '7s'; set lock_timeout = '3s'");
      const seen: unknown[] = [];
      const result = await runMigrations({
        ...options(schema, []),
        connection: { client: c },
        lockKey: key,
        lockTimeout: "150ms",
        statementTimeout: "4s",
        appliers: [
          callbackApplier({
            name: "orm",
            pending: () => Promise.resolve(["cb1"]),
            async apply(given) {
              const { rows } = await given.query(
                "select current_setting('lock_timeout') as lt, current_setting('statement_timeout') as st",
              );
              seen.push(
                rows[0],
                await locksHeld(given, { database: databaseOf(db.url), lockKey: key }),
              );
              await given.query(`create schema ${schema}; create table ${schema}.t (id int)`);
              return ["cb1"];
            },
          }),
        ],
      });
      expect(result).toEqual({ status: "applied", ids: ["cb1"] });
      expect(seen).toEqual([{ lt: "150ms", st: "4s" }, 1]);
      expect(await sessionState(c, key)).toEqual({ st: "7s", lt: "3s", tx: null, locks: 0 });
    } finally {
      await c.end();
    }
  });

  it("reports a migrator that throws inside its own transaction, rolled back, with the lock released", async () => {
    const schema = `t_cbx_${unique()}`;
    const key = lockKeyFor(schema);
    const c = await client(db.url);
    try {
      await c.query("set statement_timeout = '7s'");
      const result = await runMigrations({
        ...options(schema, []),
        connection: { client: c },
        lockKey: key,
        appliers: [
          callbackApplier({
            name: "orm",
            pending: () => Promise.resolve(["cb1"]),
            async apply(given) {
              await given.query("begin");
              await given.query(`create schema ${schema}`);
              throw new Error("the migrator failed");
            },
          }),
        ],
      });
      expect(result).toMatchObject({ status: "failed", applier: "orm", applied: [] });
      expect(result.status === "failed" && result.error).toContain("the migrator failed");
      expect(await sessionState(c, key)).toMatchObject({ st: "7s", tx: null, locks: 0 });
      const { rows } = await c.query("select 1 from pg_namespace where nspname = $1", [schema]);
      expect(rows).toEqual([]);
    } finally {
      await c.end();
    }
  });
});
