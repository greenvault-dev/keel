// The Postgres cases beyond event-log's contracts: transactions, ORMs, notifications, ordering, RLS,
// a killed listener and pruning, on a pg-test clone.
import { systemClock, systemRandom } from "@keel-kit/base";
import { fakeClock } from "@keel-kit/base/testing/clock";
import {
  composeVersionOf,
  createEventLog,
  createSink,
  type Frame,
  MAX_NAME_BYTES,
  type StoreConfig,
  type TypedBody,
  type Wakeups,
} from "@keel-kit/event-log";
import { contractEventTypes } from "@keel-kit/event-log/testing";
import { memoryLogger } from "@keel-kit/log/testing/logger";
import { type Queryable, withSettings } from "@keel-kit/pg-kit";
import { createListener, type Listener } from "@keel-kit/pg-kit/listen";
import { fromDrizzle, fromKysely } from "@keel-kit/pg-kit/orm";
import { barrier, type TestDatabase, testDatabase } from "@keel-kit/pg-test";
import { InvariantError } from "@keel-kit/result";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Kysely, PostgresDialect } from "kysely";
import { Client, type Pool } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  logMigration,
  type PgLogNames,
  pgLogStore,
  pgWakeups,
  pruneAll,
  readHead,
  writeInTx,
} from "../src/index.ts";
import { parseNotice } from "../src/wakeups.ts";
import {
  APP_ROLE,
  MIGRATIONS,
  NAMES,
  OWNER_ROLE,
  PLAIN_NAMES,
  SETTING,
  scopedBy,
  signal,
  truncate,
} from "./support.ts";

let db: TestDatabase;
let admin: Pool;
let app: Pool;

beforeAll(async () => {
  db = await testDatabase({
    reset: { schemas: [NAMES.schema, PLAIN_NAMES.schema], reseed: false },
  });
  admin = db.pool({ max: 4 });
  app = db.pool({ role: APP_ROLE, max: 8 });
});
afterAll(async () => {
  await db.close();
});
beforeEach(async () => {
  await truncate(admin);
  await truncate(admin, PLAIN_NAMES);
});

const note = (text: string): TypedBody & { text: string } => ({ type: "test.note", text });
const config = (now = 1_000): StoreConfig<TypedBody> => ({
  clock: fakeClock({ now }),
  versionOf: composeVersionOf(contractEventTypes),
});
const scoped = (): ReturnType<typeof scopedBy> => scopedBy(app);
const store = (cfg = config()) =>
  pgLogStore({ ...cfg, names: NAMES, runInScope: scoped(), rls: { setting: SETTING } });

/** A raw LISTEN connection that records every payload on the log's channel. */
async function tap(): Promise<{
  payloads: string[];
  changed: ReturnType<typeof signal>;
  end(): Promise<void>;
}> {
  const c = new Client({ connectionString: db.url });
  c.on("error", () => {});
  await c.connect();
  const payloads: string[] = [];
  const changed = signal();
  c.on("notification", (m) => {
    if (m.channel !== NAMES.channel) return;
    payloads.push(m.payload ?? "");
    changed.poke();
  });
  await c.query(`listen ${NAMES.channel}`);
  return { payloads, changed, end: () => c.end().catch(() => {}) };
}

async function count(table: string, scope: string): Promise<number> {
  const { rows } = await admin.query<{ n: number }>(
    `select count(*)::int as n from ${NAMES.schema}.${table} where scope = $1`,
    [scope],
  );
  return rows[0]?.n ?? -1;
}

/** A transaction of the app role with no scope setting. */
async function unscoped<T>(fn: (tx: Queryable) => Promise<T>): Promise<T> {
  const c = await app.connect();
  try {
    await c.query("begin");
    const out = await fn(c);
    await c.query("commit");
    return out;
  } catch (e) {
    await c.query("rollback");
    throw e;
  } finally {
    c.release();
  }
}

describe("writeInTx", () => {
  it("rolls back with the caller: no seq, no producer batch, no notification", async () => {
    const heard = await tap();
    try {
      const cfg = config();
      const c = await app.connect();
      try {
        await c.query("begin");
        await c.query("select set_config($1, $2, true)", [SETTING, "s-rollback"]);
        // Three appends, so a notification this write sent would name seq 3, which no commit below reaches.
        const outcome = await writeInTx(
          c,
          NAMES,
          cfg,
          "s-rollback",
          [
            { op: "append", body: note("a") },
            { op: "append", body: note("b") },
            { op: "append", body: note("c") },
          ],
          { producer: { id: "p", batch: 1 } },
        );
        expect(outcome.status === "landed" && outcome.seqs).toEqual([1, 2, 3]);
        await c.query("rollback");
      } finally {
        c.release();
      }
      expect((await store(cfg).head("s-rollback")).seq).toBe(0);
      expect(await count(NAMES.producers, "s-rollback")).toBe(0);
      // The producer may land batch 1 again. A second commit is the sentinel: notifications arrive in
      // commit order, so once its notice is heard, anything the rolled-back write sent was heard too.
      const again = await store(cfg).write("s-rollback", [{ op: "append", body: note("d") }], {
        producer: { id: "p", batch: 1 },
      });
      expect(again.status === "landed" && again.seqs).toEqual([1]);
      await store(cfg).write("s-rollback", [{ op: "append", body: note("e") }]);
      await heard.changed.until(() => heard.payloads.some((p) => parseNotice(p)?.seq === 2));
      expect(heard.payloads).toEqual([
        JSON.stringify({ scope: "s-rollback", seq: 1 }),
        JSON.stringify({ scope: "s-rollback", seq: 2 }),
      ]);
    } finally {
      await heard.end();
    }
  });

  it.each(["drizzle", "kysely"] as const)(
    "lands and rolls back through %s's transaction",
    async (orm) => {
      const cfg = config();
      const pool = db.pool({ role: APP_ROLE, max: 1 });
      const inTx = async (scope: string, fn: (q: Queryable) => Promise<void>): Promise<void> => {
        const run = async (q: Queryable): Promise<void> => {
          await q.query("select set_config($1, $2, true)", [SETTING, scope]);
          await fn(q);
        };
        if (orm === "drizzle")
          await drizzle({ client: pool }).transaction((tx) => run(fromDrizzle(tx, sql)));
        else {
          const k = new Kysely<Record<string, never>>({ dialect: new PostgresDialect({ pool }) });
          await k.transaction().execute((trx) => run(fromKysely(trx)));
        }
      };
      await inTx("s-orm", async (q) => {
        const o = await writeInTx(q, NAMES, cfg, "s-orm", [
          { op: "upsert", key: "k", body: note("a") },
          { op: "extend", key: "j", field: "text", body: note("x") },
        ]);
        expect(o.status === "landed" && o.seqs).toEqual([1, 2]);
      });
      await inTx("s-orm", async (q) => {
        await writeInTx(q, NAMES, cfg, "s-orm", [
          { op: "extend", key: "j", field: "text", body: note("y") },
        ]);
      });
      await expect(
        inTx("s-orm", async (q) => {
          await writeInTx(q, NAMES, cfg, "s-orm", [{ op: "append", body: note("gone") }]);
          throw new Error("roll back");
        }),
      ).rejects.toThrow("roll back");
      const page = await store(cfg).read("s-orm", 0, { limit: 10, maxBytes: 10_000 });
      expect(page.entries.map((e) => [e.seq, e.key, e.body])).toEqual([
        [1, "k", note("a")],
        [3, "j", note("xy")],
      ]);
      expect(page.head.seq).toBe(3);
    },
  );
});

describe("hub with a transactional writer", () => {
  it("announce fans out before the notification arrives, and the later wake is a no-op", async () => {
    const cfg = config();
    const s = store(cfg);
    let held: (() => void)[] = [];
    let release = false;
    const wakes = signal();
    let woken = 0;
    const listener = createListener({
      directUrl: db.url,
      applicationName: "keel_elpg_announce",
      backoff: { baseMs: 10, maxMs: 50, jitter: "full" },
      clock: systemClock(),
      random: systemRandom,
    });
    const inner = pgWakeups({ listener, channel: NAMES.channel });
    // Holds every wake until released, so the announce provably comes first.
    const wakeups: Wakeups = {
      start: (onWake, onReconnect) =>
        inner.start((scope, seq) => {
          const deliver = (): void => {
            woken += 1;
            onWake(scope, seq);
            wakes.poke();
          };
          if (release) deliver();
          else held.push(deliver);
          wakes.poke();
        }, onReconnect),
      stop: () => inner.stop(),
    };
    const hub = createEventLog({
      reader: s,
      writer: s,
      wakeups,
      clock: fakeClock(),
      maxQueued: 16,
      readPage: { limit: 100, maxBytes: 1_000_000 },
    });
    // The hub registers the channel first, so the Listener's start LISTENs on it.
    await hub.start();
    await listener.start();
    try {
      const frames: Frame[] = [];
      let markers = 0;
      const got = signal();
      const sub = hub.subscribe("s-hub", {
        frame: (f) => {
          frames.push(f);
          got.poke();
        },
        ephemeral: () => {
          markers += 1;
          got.poke();
        },
      });
      await sub.ready;
      const sink = createSink(hub, "s-hub");
      await sink.prepare();
      const outcome = await scoped()("s-hub", "write", (tx) =>
        writeInTx(tx, NAMES, cfg, "s-hub", [{ op: "append", body: note("tx") }]),
      );
      sink.announce(outcome);
      await got.until(() => frames.length === 1);
      expect(woken).toBe(0);
      await wakes.until(() => held.length === 1);
      release = true;
      for (const deliver of held) deliver();
      held = [];
      expect(woken).toBe(1);
      // A publish queues behind the wake in the scope's lane: once it arrives, the wake was handled.
      hub.publish("s-hub", note("marker"));
      await got.until(() => markers === 1);
      expect(frames.map((f) => [f.from, f.head])).toEqual([[0, 1]]);
      sub();
    } finally {
      await hub.stop();
      await listener.stop();
    }
  });
});

describe("ordering", () => {
  it("writers released together commit in seq order, dense and without duplicates", async () => {
    const heard = await tap();
    try {
      const cfg = config();
      const writers = 6;
      const gate = barrier(writers);
      const seqs = await Promise.all(
        Array.from({ length: writers }, (_, i) =>
          scoped()("s-order", "write", async (tx) => {
            await gate.arrive();
            const o = await writeInTx(tx, NAMES, cfg, "s-order", [
              { op: "append", body: note(`${i}`) },
            ]);
            return o.status === "landed" ? o.seqs[0] : undefined;
          }),
        ),
      );
      expect(seqs.toSorted((a, b) => (a ?? 0) - (b ?? 0))).toEqual([1, 2, 3, 4, 5, 6]);
      await heard.changed.until(() => heard.payloads.length === writers);
      // Notifications are delivered in commit order.
      expect(heard.payloads.map((p) => parseNotice(p)?.seq)).toEqual([1, 2, 3, 4, 5, 6]);
    } finally {
      await heard.end();
    }
  });
});

describe("extend", () => {
  it("concatenates in SQL, sending only the new text", async () => {
    const cfg = config();
    const sent: { text: string; params: unknown[] }[] = [];
    await scoped()("s-extend", "write", (tx) =>
      writeInTx(tx, NAMES, cfg, "s-extend", [
        { op: "extend", key: "k", field: "text", body: note("Hello, ") },
      ]),
    );
    const outcome = await scoped()("s-extend", "write", (tx) => {
      const recording: Queryable = {
        query: (text, params) => {
          sent.push({ text, params: params ?? [] });
          return tx.query(text, params);
        },
      };
      return writeInTx(recording, NAMES, cfg, "s-extend", [
        { op: "extend", key: "k", field: "text", body: note("wor") },
        { op: "extend", key: "k", field: "text", body: note("ld") },
      ]);
    });
    expect(outcome.status === "landed" && outcome.changes.map((c) => c.kind)).toEqual(["delta"]);
    // Neither a statement nor a parameter carries the stored prefix back; the new text goes as a parameter.
    expect(sent.filter((s) => JSON.stringify(s).includes("Hello"))).toEqual([]);
    expect(sent.some((s) => JSON.stringify(s.params).includes("world"))).toBe(true);
    const { rows } = await admin.query<{ body: unknown; rev: string }>(
      `select body, rev from ${NAMES.schema}.${NAMES.entries} where scope = 's-extend' and key = 'k'`,
    );
    expect(rows).toEqual([{ body: note("Hello, world"), rev: "2" }]);
  });
});

describe("row-level security", () => {
  it.each([NAMES.entries, NAMES.producers])(
    "preserves the cause of an insert denied on %s",
    async (table) => {
      const target = `${NAMES.schema}.${table}`;
      await admin.query(`revoke insert on ${target} from ${APP_ROLE}`);
      try {
        await expect(
          store().write("denied", [{ op: "append", body: note("x") }], {
            producer: { id: "p", batch: 1 },
          }),
        ).rejects.toMatchObject({ name: "InvariantError", cause: { code: "42501" } });
      } finally {
        await admin.query(`grant insert on ${target} to ${APP_ROLE}`);
      }
    },
  );
  it("hides and protects other scopes from the app role, and holds the table owner too", async () => {
    const cfg = config();
    await store(cfg).write("s-mine", [{ op: "append", body: note("mine") }]);
    await store(cfg).write("s-theirs", [{ op: "append", body: note("theirs") }]);
    // A transaction scoped to s-mine that asks for s-theirs sees an empty, unwritten scope.
    const mis = pgLogStore({
      ...cfg,
      names: NAMES,
      runInScope: (_scope, mode, fn) => scoped()("s-mine", mode, fn),
    });
    const page = await mis.read("s-theirs", 0, { limit: 10, maxBytes: 10_000 });
    expect([page.entries, page.head.seq]).toEqual([[], 0]);
    const raw = await withSettings(app, { [SETTING]: "s-mine" }, async (tx) => {
      const { rows } = await tx.query<{ scope: string }>(
        `select scope from ${NAMES.schema}.${NAMES.entries} union all select scope from ${NAMES.schema}.${NAMES.heads}`,
      );
      return rows.map((r) => r.scope);
    });
    expect(raw).toEqual(["s-mine", "s-mine"]);
    // The policy refuses the write; the store reports it as the app's bug, the database error as cause.
    await expect(mis.write("s-theirs", [{ op: "append", body: note("x") }])).rejects.toMatchObject({
      name: "InvariantError",
      cause: { code: "42501" },
    });
    const { rows } = await admin.query<{ relname: string; forced: boolean }>(
      `select c.relname, c.relforcerowsecurity as forced from pg_class c
       join pg_namespace n on n.oid = c.relnamespace where n.nspname = $1 and c.relkind = 'r' order by 1`,
      [NAMES.schema],
    );
    expect(rows.map((r) => r.forced)).toEqual([true, true, true]);
    // A table owner bypasses row-level security unless it is forced. The owner role is named by no
    // policy, so under FORCE it sees no row at all, even in its own scope; without FORCE it sees both.
    const asOwner = async (force: boolean): Promise<number> => {
      const c = await admin.connect();
      try {
        await c.query("begin");
        await c.query(`grant usage on schema ${NAMES.schema} to ${OWNER_ROLE}`);
        await c.query(`alter table ${NAMES.schema}.${NAMES.heads} owner to ${OWNER_ROLE}`);
        if (!force) {
          await c.query(`alter table ${NAMES.schema}.${NAMES.heads} no force row level security`);
        }
        await c.query(`set local role ${OWNER_ROLE}`);
        await c.query("select set_config($1, $2, true)", [SETTING, "s-mine"]);
        const { rows: seen } = await c.query<{ n: number }>(
          `select count(*)::int as n from ${NAMES.schema}.${NAMES.heads}`,
        );
        return seen[0]?.n ?? -1;
      } finally {
        await c.query("rollback");
        c.release();
      }
    };
    expect([await asOwner(true), await asOwner(false)]).toEqual([0, 2]);
  });

  it("the store also runs on tables without row-level security, as the app role", async () => {
    const { rows } = await admin.query<{ rls: boolean }>(
      `select c.relrowsecurity as rls from pg_class c
       join pg_namespace n on n.oid = c.relnamespace where n.nspname = $1 and c.relkind = 'r'`,
      [PLAIN_NAMES.schema],
    );
    expect(rows.map((r) => r.rls)).toEqual([false, false, false]);
    // One transaction with no scope setting serves every scope, which forced RLS would refuse.
    const s = pgLogStore({
      ...config(),
      names: PLAIN_NAMES,
      runInScope: (_scope, _mode, fn) => unscoped(fn),
    });
    await s.write("s-plain-a", [{ op: "upsert", key: "k", body: note("a") }]);
    await s.write("s-plain-b", [{ op: "append", body: note("b") }]);
    const heads = await unscoped(async (tx) => [
      (await readHead(tx, PLAIN_NAMES, "s-plain-a")).seq,
      (await readHead(tx, PLAIN_NAMES, "s-plain-b")).seq,
    ]);
    expect(heads).toEqual([1, 1]);
    expect((await s.read("s-plain-b", 0, { limit: 10, maxBytes: 10_000 })).entries).toHaveLength(1);
  });
});

describe("listener", () => {
  let listener: Listener | undefined;
  afterEach(async () => {
    await listener?.stop();
  });

  it("a killed listener backend makes the hub re-read what it was never told about", async () => {
    const cfg = config();
    const s = store(cfg);
    const remote = store(cfg);
    // Writes through this store notify a channel nobody listens on: only a re-read finds them.
    const unheard = pgLogStore({
      ...cfg,
      names: { ...NAMES, channel: "elog_unheard" },
      runInScope: scoped(),
    });
    const applicationName = "keel_elpg_kill";
    listener = createListener({
      directUrl: db.url,
      applicationName,
      backoff: { baseMs: 10, maxMs: 50, jitter: "full" },
      clock: systemClock(),
      random: systemRandom,
    });
    let reconnects = 0;
    const inner = pgWakeups({ listener, channel: NAMES.channel });
    const wakeups: Wakeups = {
      start: (onWake, onReconnect) =>
        inner.start(onWake, () => {
          reconnects += 1;
          onReconnect();
        }),
      stop: () => inner.stop(),
    };
    const hub = createEventLog({
      reader: s,
      writer: s,
      wakeups,
      clock: fakeClock(),
      maxQueued: 64,
      readPage: { limit: 100, maxBytes: 1_000_000 },
    });
    await hub.start();
    await listener.start();
    try {
      const seen = new Set<number>();
      const got = signal();
      const sub = hub.subscribe("s-kill", {
        frame: (f) => {
          for (const c of f.changes) seen.add(c.kind === "entry" ? c.entry.seq : c.seq);
          got.poke();
        },
      });
      await sub.ready;
      await remote.write("s-kill", [{ op: "append", body: note("heard") }]);
      await got.until(() => seen.has(1));
      // Committed before the kill, so the reconnect's re-read is the only way the hub learns of them.
      for (let i = 0; i < 5; i += 1)
        await unheard.write("s-kill", [{ op: "append", body: note(`${i}`) }]);
      expect(reconnects).toBe(0);
      await admin.query(
        "select pg_terminate_backend(pid) from pg_stat_activity where application_name = $1",
        [applicationName],
      );
      await got.until(() => seen.size === 6);
      expect([...seen].toSorted((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6]);
      expect(reconnects).toBe(1);
      sub();
    } finally {
      await hub.stop();
    }
  });
});

/** The URL of another database on the test server, as the admin role. */
const urlOf = (name: string): string => {
  const u = new URL(db.url);
  u.pathname = `/${name}`;
  return u.toString();
};
/** Runs fn on one connection to the named database, as the admin role. */
const inDatabase = async <T>(name: string, fn: (c: Client) => Promise<T>): Promise<T> => {
  const c = new Client({ connectionString: urlOf(name) });
  c.on("error", () => {});
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
};
/** The plain heads table's oid and storage file: what a copied database repeats. */
const identity = (c: Client): Promise<string | undefined> =>
  c
    .query<{ id: string }>(
      `select c.oid::text || ':' || pg_relation_filenode(c.oid)::text as id from pg_class c
       join pg_namespace n on n.oid = c.relnamespace where n.nspname = $1 and c.relname = $2`,
      [PLAIN_NAMES.schema, PLAIN_NAMES.heads],
    )
    .then((r) => r.rows[0]?.id);

/** The app's bug: a runInScope whose RLS setting names no scope (undefined), or another one. */
const wrong = (value: string | undefined): ReturnType<typeof scopedBy> =>
  value === undefined
    ? (_scope, _mode, fn) => unscoped(fn)
    : (_scope, mode, fn) =>
        withSettings(
          app,
          { [SETTING]: value },
          fn,
          mode === "read" ? { snapshot: true } : undefined,
        );

describe("epochs and seams", () => {
  it("resetScope and dropScope take the epoch from newEpoch and log what they did", async () => {
    const logger = memoryLogger();
    const s = pgLogStore({
      ...config(),
      newEpoch: () => "fixedepoch",
      logger,
      names: NAMES,
      runInScope: scoped(),
    });
    await s.write("s-seam", [{ op: "append", body: note("a") }]);
    expect(await s.resetScope("s-seam")).toEqual({
      epoch: "fixedepoch",
      seq: 0,
      floor: 0,
      size: 0,
      gone: false,
    });
    expect((await s.head("s-seam")).epoch).toBe("fixedepoch");
    await s.dropScope("s-seam");
    expect((await s.head("s-seam")).gone).toBe(true);
    expect(logger.lines.map((l) => [l.event, l.scope])).toEqual([
      ["event_log.pg.reset", "s-seam"],
      ["event_log.pg.drop", "s-seam"],
    ]);
  });

  it("a TRUNCATE of the log gives every scope a new epoch, so old cursors read as a reset", async () => {
    const s = store();
    await s.write("s-wiped", [{ op: "append", body: note("a") }]);
    const before = [(await s.head("s-wiped")).epoch, (await s.head("s-never")).epoch];
    await truncate(admin);
    const after = [(await s.head("s-wiped")).epoch, (await s.head("s-never")).epoch];
    expect(after[0]).not.toBe(before[0]);
    expect(after[1]).not.toBe(before[1]);
    // The first write keeps the epoch a reader already saw.
    await s.write("s-wiped", [{ op: "append", body: note("b") }]);
    expect((await s.head("s-wiped")).epoch).toBe(after[0]);
  });

  it("a database copied from another, with the same table oids and files, gives scopes new epochs", async () => {
    // A copy repeats the heads table's oid and storage file, as a fresh cluster that ran the same
    // migrations does; a cursor from the original must read as a reset in the copy.
    const base = `elpg_epoch_${process.pid}_${Date.now()}`;
    const [original, copy] = [`${base}_a`, `${base}_b`];
    const plain = MIGRATIONS.find((m) => m.sql.includes(`"${PLAIN_NAMES.schema}"`));
    if (plain === undefined) throw new Error("no fixture migration for the plain log");
    await admin.query(`create database ${original}`);
    try {
      const before = await inDatabase(original, async (c) => {
        await c.query(plain.sql);
        return [await identity(c), (await readHead(c, PLAIN_NAMES, "s-copied")).epoch];
      });
      await admin.query(`create database ${copy} template ${original}`);
      const inCopy = await inDatabase(copy, async (c) => [
        await identity(c),
        (await readHead(c, PLAIN_NAMES, "s-copied")).epoch,
      ]);
      expect(inCopy[0]).toBe(before[0]);
      expect(inCopy[1]).not.toBe(before[1]);
      // Every process still derives the same epoch for the same database.
      const again = await inDatabase(original, (c) => readHead(c, PLAIN_NAMES, "s-copied"));
      expect(again.epoch).toBe(before[1]);
    } finally {
      await admin.query(`drop database if exists ${copy} with (force)`);
      await admin.query(`drop database if exists ${original} with (force)`);
    }
  });
});

describe("a runInScope whose setting does not name the scope", () => {
  it("with rls given, every call throws InvariantError instead of reading an empty scope", async () => {
    await store().write("s-held", [{ op: "append", body: note("a") }]);
    for (const value of [undefined, "s-other"]) {
      const s = pgLogStore({
        ...config(),
        names: NAMES,
        runInScope: wrong(value),
        rls: { setting: SETTING },
      });
      await expect(s.head("s-held")).rejects.toThrow(/runInScope set app\.scope to/);
      await expect(s.read("s-held", 0, { limit: 10, maxBytes: 10_000 })).rejects.toThrow(
        InvariantError,
      );
      await expect(s.write("s-held", [{ op: "append", body: note("b") }])).rejects.toThrow(
        InvariantError,
      );
    }
    expect(await count(NAMES.entries, "s-held")).toBe(1);
  });

  it("without rls, a write the policy refuses throws InvariantError naming the cause", async () => {
    const s = pgLogStore({ ...config(), names: NAMES, runInScope: wrong("s-other") });
    const failure = s.write("s-mismatch", [{ op: "append", body: note("a") }]);
    await expect(failure).rejects.toThrow(InvariantError);
    await expect(failure).rejects.toThrow(/row-level-security setting equals the scope/);
  });

  it("refuses an rls setting that is not a dotted custom setting", () => {
    expect(() =>
      pgLogStore({ ...config(), names: NAMES, runInScope: scoped(), rls: { setting: "role" } }),
    ).toThrow(InvariantError);
  });
});

/** Distinct three-byte characters (U+4E00 onwards), padded to MAX_NAME_BYTES: nothing to compress. */
const incompressible = (seed: number): string => {
  const wide = Array.from({ length: Math.floor(MAX_NAME_BYTES / 3) }, (_, i) =>
    String.fromCodePoint(0x4e00 + ((i * 7919 + seed) % 20_000)),
  ).join("");
  return wide + "x".repeat(MAX_NAME_BYTES - Buffer.byteLength(wide));
};

describe("limits of Postgres", () => {
  it("stores a scope, a key and a producer id at the byte limit, as incompressible text", async () => {
    const [scope, key, producer] = [incompressible(1), incompressible(2), incompressible(3)];
    expect([scope, key, producer].map((x) => Buffer.byteLength(x))).toEqual([
      MAX_NAME_BYTES,
      MAX_NAME_BYTES,
      MAX_NAME_BYTES,
    ]);
    const s = store();
    const landed = await s.write(scope, [{ op: "upsert", key, body: note("a") }], {
      producer: { id: producer, batch: 1 },
    });
    expect(landed.status).toBe("landed");
    const page = await s.read(scope, 0, { limit: 10, maxBytes: 10_000 });
    expect(page.entries.map((e) => e.key)).toEqual([key]);
  });

  it("runs on names that are reserved words", async () => {
    const names: PgLogNames = {
      schema: "user",
      entries: "order",
      heads: "table",
      producers: "select",
      channel: "group",
    };
    const c = await admin.connect();
    try {
      await c.query("begin");
      await c.query(logMigration(names, { id: "0001_reserved" }).sql);
      const outcome = await writeInTx(c, names, config(), "s-reserved", [
        { op: "upsert", key: "k", body: note("a") },
      ]);
      expect(outcome.status === "landed" && outcome.seqs).toEqual([1]);
      expect((await readHead(c, names, "s-reserved")).seq).toBe(1);
    } finally {
      await c.query("rollback");
      c.release();
    }
  });
});

describe("pruneAll", () => {
  it("raises floors across scopes, keeps pruned keys' rev and pos, and drops idle producers", async () => {
    const old = config(1_000);
    for (const scope of ["s-prune-a", "s-prune-b"]) {
      await store(old).write(
        scope,
        [
          { op: "upsert", key: "k", body: note("a") },
          { op: "append", body: note("b") },
        ],
        { producer: { id: `idle-${scope}`, batch: 1 } },
      );
    }
    const fresh = config(Date.now());
    await store(fresh).write("s-prune-a", [{ op: "append", body: note("fresh") }], {
      producer: { id: "active", batch: 1 },
    });
    const result = await pruneAll(admin, NAMES, { olderThanMs: 60_000, batch: 1 });
    expect(result).toEqual({ removed: 4, scopes: 2 });
    const a = await readHead(admin, NAMES, "s-prune-a");
    const b = await readHead(admin, NAMES, "s-prune-b");
    expect([a.floor, a.size, b.floor, b.size]).toEqual([2, 1, 2, 0]);
    const { rows } = await admin.query<{ producer: string }>(
      `select producer from ${NAMES.schema}.${NAMES.producers} order by 1`,
    );
    expect(rows.map((r) => r.producer)).toEqual(["active"]);
    const back = await store(fresh).write("s-prune-b", [
      { op: "upsert", key: "k", body: note("c") },
    ]);
    const change = back.status === "landed" ? back.changes[0] : undefined;
    expect(
      change?.kind === "entry" ? [change.entry.seq, change.entry.rev, change.entry.pos] : [],
    ).toEqual([3, 2, 1]);
    expect(await pruneAll(admin, NAMES, { olderThanMs: 60_000, batch: 10 })).toEqual({
      removed: 0,
      scopes: 0,
    });
  });

  it("refuses a role held to row-level security before pruning, even inside one scope", async () => {
    await store(config(1_000)).write("s-prune-held", [{ op: "append", body: note("a") }]);
    const args = { olderThanMs: 60_000, batch: 10 };
    await expect(pruneAll(app, NAMES, args)).rejects.toThrow(InvariantError);
    await expect(pruneAll(app, NAMES, args)).rejects.toThrow(/row-level security/);
    await expect(
      withSettings(app, { [SETTING]: "s-prune-held" }, (tx) => pruneAll(tx, NAMES, args)),
    ).rejects.toThrow(InvariantError);
    expect((await readHead(admin, NAMES, "s-prune-held")).size).toBe(1);
    expect(await pruneAll(app, PLAIN_NAMES, args)).toEqual({ removed: 0, scopes: 0 });
  });
});
