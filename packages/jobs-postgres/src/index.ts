import type { JsonObject } from "@keel-kit/base";
import type { DueSlot } from "@keel-kit/jobs";
import type { Logger } from "@keel-kit/log";
import {
  checkIdentifier,
  currentSetting,
  type Queryable,
  quoteIdentifier,
  type ScopeSettings,
  settingsStatement,
  withSettings,
} from "@keel-kit/pg-kit";
import {
  defineFailures,
  err,
  type FailureOf,
  type Failures,
  invariant,
  ok,
  type Result,
} from "@keel-kit/result";
import type { Pool, PoolClient } from "pg";
import { type Job, PgBoss, type SendOptions, type WorkOptions } from "pg-boss";
import { z } from "zod";

export const EnqueueFailures: Failures<{ unscoped: {}; scope_mismatch: { field: string } }> =
  defineFailures({
    unscoped: z.object({}),
    scope_mismatch: z.object({ field: z.string() }),
  });
export type EnqueueFailure = FailureOf<typeof EnqueueFailures>;
export interface EnqueueOptions {
  send?: Omit<SendOptions, "db">;
  stamp?: { setting: string; field: string };
  /** Optional queue deduplication for jobs' due slot. Persist the slot claim in this transaction too. */
  slot?: DueSlot;
}
export async function enqueueInTx(
  tx: Queryable,
  boss: PgBoss,
  queue: string,
  data: JsonObject,
  o: EnqueueOptions = {},
): Promise<Result<{ id?: string; deduplicated: boolean }, EnqueueFailure>> {
  const payload = { ...data };
  if (o.stamp) {
    const { setting, field } = o.stamp;
    settingsStatement({ [setting]: "scope" });
    invariant(field.length > 0 && field !== "__proto__", "invalid scope field");
    const scope = await currentSetting(tx, setting);
    if (!scope) return err(EnqueueFailures.make("unscoped", "transaction has no scope"));
    if (Object.hasOwn(payload, field) && payload[field] !== scope)
      return err(
        EnqueueFailures.make("scope_mismatch", "payload conflicts with transaction", { field }),
      );
    payload[field] = scope;
  }
  const id = await boss.send(queue, payload, {
    ...o.send,
    ...(o.slot ? { singletonKey: o.slot.key } : {}),
    db: { executeSql: (text, params) => tx.query(text, params) },
  });
  return ok(id === null ? { deduplicated: true } : { id, deduplicated: false });
}
export function createJobs(o: {
  url: string;
  schema: string;
  max: number;
  supervise: boolean;
  logger?: Logger;
}): PgBoss {
  const boss = new PgBoss({
    connectionString: o.url,
    schema: checkIdentifier(o.schema, "jobs schema"),
    max: o.max,
    supervise: o.supervise,
    migrate: false,
    schedule: false,
  });
  boss.on("error", () => o.logger?.warn("jobs.connection_error"));
  return boss;
}
export async function installJobs(o: { ownerUrl: string; schema: string }): Promise<void> {
  const boss = new PgBoss({
    connectionString: o.ownerUrl,
    schema: checkIdentifier(o.schema, "jobs schema"),
    supervise: false,
    migrate: true,
    schedule: false,
  });
  try {
    await boss.start();
  } finally {
    await boss.stop();
  }
}
export async function grantJobs(
  owner: Queryable,
  o: { schema: string; role: string },
): Promise<void> {
  const schema = quoteIdentifier(o.schema, "jobs schema"),
    role = quoteIdentifier(o.role, "worker role");
  await owner.query("GRANT USAGE ON SCHEMA " + schema + " TO " + role);
  await owner.query(
    "GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA " + schema + " TO " + role,
  );
  await owner.query("REVOKE INSERT, UPDATE, DELETE ON " + schema + ".version FROM " + role);
  await owner.query("GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA " + schema + " TO " + role);
}
export async function scopedWorker<T extends JsonObject>(
  boss: PgBoss,
  pool: Pool,
  queue: string,
  o: {
    settingsFor(data: T): ScopeSettings | undefined;
    options?: Omit<
      WorkOptions,
      "includeMetadata" | "transactional" | "perJobResults" | "batchSize"
    >;
    logger?: Logger;
  },
  handler: (job: Job<T>, tx: PoolClient) => Promise<void>,
): Promise<string> {
  return boss.work<T>(queue, { ...o.options, batchSize: 1 }, async (jobs) => {
    for (const job of jobs) {
      const settings = o.settingsFor(job.data);
      if (!settings || Object.keys(settings).length === 0) {
        o.logger?.warn("jobs.unscoped");
        throw new Error("job lacks scope");
      }
      await withSettings(pool, settings, (tx) => handler(job, tx));
    }
  });
}
