// event-log's reader, store and hub contracts on a pg-test clone, as the RLS-scoped app role.
import { systemClock, systemRandom } from "@keel-kit/base";
import { vitestApi } from "@keel-kit/contract-kit/vitest";
import type { LogStore, StoreConfig, TypedBody, Wakeups } from "@keel-kit/event-log";
import {
  applyToStore,
  describeHubConformance,
  describeLogReaderConformance,
  describeLogStoreConformance,
  type HubSubject,
} from "@keel-kit/event-log/testing";
import { createListener } from "@keel-kit/pg-kit/listen";
import { type TestDatabase, testDatabase } from "@keel-kit/pg-test";
import type { Pool } from "pg";
import { afterAll, beforeAll } from "vitest";
import { pgLogStore, pgWakeups, writeInTx } from "../src/index.ts";
import { APP_ROLE, NAMES, scopedBy, signal, truncate } from "./support.ts";

let db: TestDatabase;
let admin: Pool;
let app: Pool;

beforeAll(async () => {
  db = await testDatabase({ reset: { schemas: [NAMES.schema], reseed: false } });
  admin = db.pool({ max: 2 });
  app = db.pool({ role: APP_ROLE, max: 6 });
});
afterAll(async () => {
  await db.close();
});

const storeOn = (cfg: StoreConfig<TypedBody>, names = NAMES): LogStore =>
  pgLogStore({ ...cfg, names, runInScope: scopedBy(app) });

describeLogStoreConformance(
  () => async (cfg) => {
    await truncate(admin);
    return storeOn(cfg);
  },
  vitestApi,
  { label: "pgLogStore" },
);

// The reader contract lands its writes through writeInTx in transactions this test owns.
describeLogReaderConformance(
  () => async (cfg) => {
    await truncate(admin);
    const store = storeOn(cfg);
    return {
      reader: store,
      async apply(scope, step) {
        if (step.do !== "write") return applyToStore(store, scope, step);
        await scopedBy(app)(scope, "write", (tx) =>
          writeInTx(
            tx,
            NAMES,
            cfg,
            scope,
            step.writes,
            step.producer === undefined ? undefined : { producer: step.producer },
          ),
        );
      },
    };
  },
  vitestApi,
  { label: "pgLogStore read, writeInTx write" },
);

let listeners = 0;

/** Whether a write took seqs, so its commit sent a notification. */
const moved = (o: Awaited<ReturnType<LogStore["write"]>>): boolean =>
  o.status === "landed" && o.head.seq > o.from;

/**
 * The hub's subject on real notifications. Wakes arrive on a pg-kit Listener; settle() waits until as
 * many wakes reached the hub as notifying commits were made. A lost remote write goes to a channel
 * nobody listens on, and reconnect() kills the listener's backend.
 */
async function hubSubject(cfg: StoreConfig<TypedBody>): Promise<HubSubject> {
  await truncate(admin);
  listeners += 1;
  const applicationName = `keel_elpg_listen_${listeners}`;
  const listener = createListener({
    directUrl: db.url,
    applicationName,
    backoff: { baseMs: 10, maxMs: 50, jitter: "full" },
    clock: systemClock(),
    random: systemRandom,
    connectTimeoutMs: 2000,
  });
  let expected = 0;
  let received = 0;
  let reconnects = 0;
  const changed = signal();
  const inner = pgWakeups({ listener, channel: NAMES.channel });
  // The Listener starts after the wakeups registered the channel, so its start LISTENs on it.
  const wakeups: Wakeups = {
    start: async (onWake, onReconnect) => {
      await inner.start(
        (scope, seq) => {
          received += 1;
          changed.poke();
          onWake(scope, seq);
        },
        () => {
          reconnects += 1;
          changed.poke();
          onReconnect();
        },
      );
      await listener.start();
    },
    async stop() {
      await inner.stop();
      await listener.stop();
    },
  };
  const base = storeOn(cfg);
  const counted = <O extends { status: string }>(o: O, notified: (o: O) => boolean): O => {
    if (notified(o)) expected += 1;
    return o;
  };
  const store: LogStore = {
    ...base,
    write: async (scope, w, o) => counted(await base.write(scope, w, o), moved),
    writeWith: async (scope, plan, o) => counted(await base.writeWith(scope, plan, o), moved),
    async resetScope(scope) {
      const head = await base.resetScope(scope);
      if (!head.gone) expected += 1;
      return head;
    },
    async dropScope(scope) {
      await base.dropScope(scope);
      expected += 1;
    },
  };
  const remote = storeOn(cfg);
  const lost = storeOn(cfg, { ...NAMES, channel: "elog_unheard" });
  return {
    store,
    wakeups,
    async remoteWrite(scope, w, o) {
      if (o?.lost === true) return lost.write(scope, w);
      return counted(await remote.write(scope, w), moved);
    },
    async reconnect() {
      const before = reconnects;
      await admin.query(
        "select pg_terminate_backend(pid) from pg_stat_activity where application_name = $1",
        [applicationName],
      );
      await changed.until(() => reconnects > before);
    },
    settle: () => changed.until(() => received >= expected),
  };
}

describeHubConformance(() => hubSubject, vitestApi, { label: "pgLogStore and pgWakeups" });
