# @keel-kit/jobs-postgres

## Purpose

Enqueue work in the same Postgres transaction as the application write. Copy a transaction setting into the payload and restore scope inside each worker's own transaction.

## Install

Install `@keel-kit/jobs-postgres`, its peers including the exact pg-boss version in the manifest, pg and @types/pg. Use a dedicated schema. Run `installJobs({ ownerUrl, schema })` as owner and call `grantJobs(owner, { schema, role })` for the worker login after migration. Keep schema ownership separate.

## API

Run this ES module with JOBS_URL pointing at a disposable runtime database provisioned as above with schema outbox. The deliberate rollback leaves no job.

```js
import { createPool, withSettings } from "@keel-kit/pg-kit";
import { createJobs, enqueueInTx } from "@keel-kit/jobs-postgres";

const url = process.env.JOBS_URL;
if (!url) throw new Error("Set JOBS_URL to a disposable database");
const pool = createPool({ url, applicationName: "example", max: 2 });
const boss = createJobs({ url, schema: "outbox", max: 2, supervise: false });
const rollback = new Error("example rollback");
try {
  await boss.start();
  await boss.createQueue("letters", { retryLimit: 0 });
  await withSettings(pool, { "app.tenant": "demo" }, async tx => {
    const sent = await enqueueInTx(tx, boss, "letters", { kind: "paired" }, {
      stamp: { setting: "app.tenant", field: "tenant" },
    });
    if (!sent.ok) throw new Error(sent.error.kind);
    throw rollback;
  });
} catch (error) {
  if (error !== rollback) throw error;
  console.log(true);
} finally {
  await boss.stop();
  await pool.end();
}
```

## Seams

Use pg-kit's `fromDrizzle` or `fromKysely` for ORM transactions. Supply a checked-out transaction throughout. The result distinguishes deduplication from an inserted ID. SQL errors reject the transaction. An optional jobs `DueSlot` supplies the singleton key. Persist the unique slot claim in your own transaction for durable deduplication.

## Testing

Run the database project with Docker and pg-test. The test uses raw pg, Drizzle and Kysely, contending sends and a worker reading an RLS table as a non-owner.

## Lessons

Restrict queue access to trusted producers and workers. A role with write access to the queue can supply arbitrary job fields. In `scopedWorker`, validate stamped data in `settingsFor` and return undefined for missing scope. The handler gets a scoped connection for one job. Completion happens separately, so handlers must tolerate redelivery. Run a supervisor for maintenance and stop the boss on shutdown.
