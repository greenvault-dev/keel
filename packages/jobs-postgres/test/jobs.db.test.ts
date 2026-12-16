import { type Queryable, withSettings, withTransaction } from "@keel-kit/pg-kit";
import { fromDrizzle, fromKysely } from "@keel-kit/pg-kit/orm";
import { testDatabase } from "@keel-kit/pg-test";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Kysely, PostgresDialect } from "kysely";
import { expect, it } from "vitest";
import { createJobs, enqueueInTx, grantJobs, scopedWorker } from "../src/index.ts";

it("joins pg and ORM transactions, isolates handlers by RLS and arbitrates concurrent claims", async () => {
  const db = await testDatabase({ reset: "none" }),
    role = "jobs_runtime",
    schema = "outbox";
  const owner = db.pool(),
    pool = db.pool({ role }),
    boss = createJobs({ url: db.urlAs(role), schema, max: 4, supervise: false });
  try {
    await grantJobs(owner, { schema, role });
    await owner.query(`create table items (tenant text);
 insert into items values ('a'),('b');
 alter table items enable row level security;
 create policy scoped on items using (tenant=current_setting('app.tenant'));
 grant select on items to jobs_runtime`);
    await expect(pool.query("alter schema outbox rename to other")).rejects.toMatchObject({
      code: "42501",
    });
    await boss.start();
    const queue = "letters",
      stamp = { setting: "app.tenant", field: "tenant" };
    await boss.createQueue(queue, { retryLimit: 0 });
    const count = async () =>
      (await owner.query("select id from outbox.job where name='letters'")).rows.length;
    const send = (tx: Queryable) => enqueueInTx(tx, boss, queue, {}, { stamp });
    expect(await withTransaction(pool, send)).toMatchObject({ error: { kind: "unscoped" } });
    expect(
      await withSettings(pool, { "app.tenant": "a" }, (tx) =>
        enqueueInTx(tx, boss, queue, { tenant: "b" }, { stamp }),
      ),
    ).toMatchObject({ error: { kind: "scope_mismatch" } });
    const k = new Kysely<Record<string, never>>({ dialect: new PostgresDialect({ pool }) });
    type Run = (fn: (tx: Queryable) => Promise<void>) => Promise<void>;
    const runners: Run[] = [
      (fn) => withTransaction(pool, fn),
      (fn) => drizzle({ client: pool }).transaction((tx) => fn(fromDrizzle(tx, sql))),
      (fn) => k.transaction().execute((tx) => fn(fromKysely(tx))),
    ];
    for (const run of runners) {
      const before = await count();
      const add = async (tx: Queryable) => {
        await tx.query("select set_config($1,$2,true)", [stamp.setting, "a"]);
        expect(await send(tx)).toMatchObject({ value: { deduplicated: false } });
      };
      await expect(
        run(async (tx) => {
          await add(tx);
          throw new Error("rollback");
        }),
      ).rejects.toThrow("rollback");
      expect(await count()).toBe(before);
      await run(add);
      expect(await count()).toBe(before + 1);
    }
    const results = await Promise.all(
      [1, 2].map(() =>
        withSettings(pool, { "app.tenant": "a" }, (tx) =>
          enqueueInTx(
            tx,
            boss,
            queue,
            {},
            { stamp, send: { singletonKey: "same", singletonSeconds: 3600 } },
          ),
        ),
      ),
    );
    expect(results.filter((x) => x.ok && x.value.deduplicated)).toEqual([
      { ok: true, value: { deduplicated: true } },
    ]);
    await boss.send(queue, {});
    const seen: string[] = [];
    await scopedWorker(
      boss,
      pool,
      queue,
      {
        settingsFor: (d) => (typeof d.tenant === "string" ? { "app.tenant": d.tenant } : undefined),
        options: { pollingIntervalSeconds: 0.5 },
      },
      async (_, tx) => {
        for (const row of (await tx.query<{ tenant: string }>("select tenant from items")).rows)
          seen.push(row.tenant);
      },
    );
    await expect
      .poll(
        async () =>
          (
            await owner.query("select state from outbox.job where name='letters' order by state")
          ).rows.map((r) => r.state),
        { timeout: 7000 },
      )
      .toEqual(["completed", "completed", "completed", "completed", "failed"]);
    expect(seen).toEqual(["a", "a", "a", "a"]);
  } finally {
    await boss.stop();
    await db.close();
  }
});
