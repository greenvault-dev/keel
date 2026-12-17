import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { systemClock } from "@keel-kit/base";
import { vitestApi } from "@keel-kit/contract-kit/vitest";
import { composeVersionOf, type StoreConfig, type TypedBody } from "@keel-kit/event-log";
import {
  applyToStore,
  contractEventTypes,
  describeHubConformance,
  describeLogReaderConformance,
  describeLogStoreConformance,
} from "@keel-kit/event-log/testing";
import { memoryWakeups } from "@keel-kit/event-log/testing/log-store";
import { InvariantError } from "@keel-kit/result";
import { createWriteGate, migrate, openDatabase } from "@keel-kit/sqlite-kit";
import { afterEach, expect, it } from "vitest";
import { sqliteLogMigration, sqliteLogStore } from "../src/index.ts";

const prefix = "activity";
const migration = sqliteLogMigration({ prefix, id: 1 });
const defaults = { clock: systemClock(), versionOf: composeVersionOf(contractEventTypes) };
const folders: string[] = [];
const connections: DatabaseSync[] = [];
afterEach(() => {
  for (const db of connections.splice(0)) if (db.isOpen) db.close();
  for (const dir of folders.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function freshPath() {
  const dir = mkdtempSync(join(tmpdir(), "event-log-"));
  folders.push(dir);
  return join(dir, "events.db");
}

function open(cfg: StoreConfig<TypedBody> = defaults, path = freshPath()) {
  const result = openDatabase({
    path,
    foreignKeys: true,
    synchronous: "NORMAL",
    busyTimeoutMs: 1000,
  });
  if (!result.ok) throw new Error(result.error.message);
  const db = result.value;
  connections.push(db);
  const migrated = migrate(db, [migration]);
  if (!migrated.ok) throw new Error(migrated.error.message);
  const gate = createWriteGate(db, cfg.clock);
  return { store: sqliteLogStore({ ...cfg, db, prefix, gate }), db, gate, path };
}

describeLogStoreConformance(() => (cfg) => open(cfg).store, vitestApi);
describeLogReaderConformance(
  () => (cfg) => {
    const { store: reader } = open(cfg);
    return { reader, apply: (scope, step) => applyToStore(reader, scope, step) };
  },
  vitestApi,
);
describeHubConformance(
  () => (cfg) => {
    const { store, path } = open(cfg);
    const remote = open(cfg, path).store;
    const wakeups = memoryWakeups();
    return {
      store,
      wakeups,
      async remoteWrite(scope, writes, options) {
        const result = await remote.write(scope, writes);
        if (!options?.lost && result.status === "landed") wakeups.wake(scope, result.head.seq);
        return result;
      },
      async reconnect() {
        wakeups.reconnect();
      },
      async settle() {},
    };
  },
  vitestApi,
);

const scope = "feed";
const options = { producer: { id: "writer", batch: 1 } };
const write = { op: "upsert", key: "k", body: { type: "test.note", text: "one" } } as const;
const limits = { limit: 5, maxBytes: 1024 };

it("keeps epochs, producer watermarks, pruned keys and retirement across reopens", async () => {
  const first = open();
  const before = await first.store.head(scope);
  await first.store.write(scope, [write], options);
  await first.store.prune(scope, { seq: 2 });
  await first.store.dropScope("old");
  first.db.close();

  const { store } = open(defaults, first.path);
  expect(await store.head(scope)).toEqual({ ...before, seq: 1, floor: 1 });
  expect((await store.write(scope, [write], options)).status).toBe("duplicate");
  expect((await store.write("old", [write])).status).toBe("scope_gone");
  await store.write(scope, [write]);
  expect((await store.read(scope, 1, limits)).entries).toMatchObject([
    { seq: 2, pos: 1, rev: 2, body: write.body },
  ]);
  expect((await open().store.head(scope)).epoch).not.toBe(before.epoch);
});

it("keeps a frozen log readable and rejects mutations, including a plan frozen before commit", async () => {
  const { store, gate } = open();
  const head = await store.head(scope);
  const frozen = { cause: { kind: "frozen" } };
  await expect(
    store.writeWith(
      scope,
      async () => {
        gate.freeze();
        return [write];
      },
      options,
    ),
  ).rejects.toMatchObject(frozen);
  await expect(store.write(scope, [write], options)).rejects.toMatchObject(frozen);
  await expect(store.prune(scope, { seq: 2 })).rejects.toMatchObject(frozen);
  await expect(store.resetScope(scope)).rejects.toMatchObject(frozen);
  await expect(store.dropScope(scope)).rejects.toMatchObject(frozen);
  expect(await store.read(scope, 0, limits)).toEqual({ head, entries: [], more: false });
  gate.thaw();
  expect(await store.write(scope, [write], options)).toMatchObject({ status: "landed", seqs: [1] });
});

it("rolls back entries and head if SQLite refuses the producer record", async () => {
  const { store, db } = open();
  const before = await store.head(scope);
  db.exec(`CREATE TEMP TRIGGER fail_batch BEFORE INSERT ON activity_producers
    BEGIN SELECT RAISE(ABORT, 'producer refused'); END`);
  await expect(store.write(scope, [write], options)).rejects.toThrow("producer refused");
  expect(await store.read(scope, 0, limits)).toEqual({ head: before, entries: [], more: false });
});

it("rejects unsafe prefixes before running SQL", () => {
  const { db } = open();
  for (const invalid of ["", "sqlite", "sqlite_log", 'bad"name', "bad;name"]) {
    expect(() => sqliteLogMigration({ id: 2, prefix: invalid })).toThrow(InvariantError);
    expect(() => sqliteLogStore({ ...defaults, db, prefix: invalid })).toThrow(InvariantError);
  }
});

it("orders plans across connections while readers see only committed values", async () => {
  const { store, path } = open();
  const other = open(defaults, path).store;
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const first = store.writeWith(scope, async () => {
    entered.resolve();
    await resume.promise;
    return [write];
  });
  await entered.promise;
  const second = other.writeWith(scope, async (get) => {
    const held = await get(write.key);
    expect(held?.body).toEqual(write.body);
    return [{ op: "remove", key: write.key }];
  });
  const during = await other.head(scope);
  resume.resolve();
  await Promise.all([first, second]);
  expect(during.seq).toBe(0);
  expect(await store.head(scope)).toMatchObject({ seq: 2, size: 1 });
});

it("reads one snapshot across chunks while another connection resets the scope", async () => {
  const { store, path } = open();
  const other = open(defaults, path).store;
  const count = 350;
  await store.write(
    scope,
    Array.from({ length: count }, () => ({ op: "append" as const, body: write.body })),
  );
  const [page, reset] = await Promise.all([
    store.window(scope, { limit: count, maxBytes: Infinity }),
    other.resetScope(scope),
  ]);
  expect(page.head.seq).toBe(count);
  expect(page.entries.map((e) => e.seq)).toEqual(Array.from({ length: count }, (_, i) => i + 1));
  expect(reset.seq).toBe(0);
});
