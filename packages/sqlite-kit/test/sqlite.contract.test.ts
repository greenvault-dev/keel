// The conformance kit of the design: each rule runs against a file database opened by openDatabase and
// against memoryDatabase, except WAL and busy_timeout, which only a file has.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Worker } from "node:worker_threads";
import { fakeClock } from "@keel-kit/base/testing/clock";
import { describe, expect, it } from "vitest";
import {
  catalogSnapshot,
  createWriteGate,
  migrate,
  type SqliteMigration,
  transaction,
} from "../src/index.ts";
import { memoryDatabase } from "../src/testing/database.ts";
import { errcodeOf, failure, openFile, scalar, tempDir, track, unwrap } from "./support/files.ts";
import { PARENT_CHILD, REBUILD } from "./support/rebuild.ts";

const SQLITE_BUSY = 5;
const SQLITE_READONLY = 8;
const SQLITE_CONSTRAINT = 19;

const MS: readonly SqliteMigration[] = [
  {
    id: 1,
    name: "accounts",
    up: `CREATE TABLE accounts (id INTEGER PRIMARY KEY, email TEXT NOT NULL UNIQUE);
         CREATE TABLE runs (id INTEGER NOT NULL);
         INSERT INTO runs VALUES (1);`,
  },
  {
    id: 2,
    name: "sessions",
    up: (db) => {
      db.exec(
        "CREATE TABLE sessions (token TEXT PRIMARY KEY, account INTEGER REFERENCES accounts(id))",
      );
      db.exec("INSERT INTO runs VALUES (2)");
    },
  },
  {
    id: 3,
    name: "session index",
    up: "CREATE INDEX sessions_account ON sessions (account); INSERT INTO runs VALUES (3);",
  },
];

const runs = (db: DatabaseSync): unknown[] =>
  db
    .prepare("SELECT id FROM runs ORDER BY rowid")
    .all()
    .map((r) => r["id"]);

const tables = (db: DatabaseSync): unknown[] =>
  db
    .prepare("SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name")
    .all()
    .map((r) => r["name"]);

interface Subject {
  name: string;
  fresh: () => DatabaseSync;
}

const SUBJECTS: readonly Subject[] = [
  { name: "file database", fresh: () => openFile() },
  { name: "memoryDatabase", fresh: () => track(memoryDatabase([])) },
];

describe.each(SUBJECTS)("$name", ({ fresh }) => {
  it("migrates from 0", () => {
    const db = fresh();
    expect(unwrap(migrate(db, MS))).toEqual({ from: 0, to: 3 });
    expect(scalar(db, "PRAGMA user_version")).toBe(3);
    expect(runs(db)).toEqual([1, 2, 3]);
  });

  it("migrates from a middle version, running only what is pending", () => {
    const db = fresh();
    expect(unwrap(migrate(db, MS.slice(0, 1)))).toEqual({ from: 0, to: 1 });
    expect(unwrap(migrate(db, MS))).toEqual({ from: 1, to: 3 });
    expect(runs(db)).toEqual([1, 2, 3]);
  });

  it("reports a current database as from === to and runs nothing", () => {
    const db = fresh();
    unwrap(migrate(db, MS));
    expect(unwrap(migrate(db, MS))).toEqual({ from: 3, to: 3 });
    expect(runs(db)).toEqual([1, 2, 3]);
  });

  it("never touches a too_new database", () => {
    const db = fresh();
    unwrap(migrate(db, MS));
    const before = catalogSnapshot(db);
    const extra: SqliteMigration = { id: 2, name: "late", up: "CREATE TABLE late (x)" };
    const f = failure(migrate(db, [MS[0] ?? extra, extra]));
    expect(f.kind).toBe("too_new");
    expect(f).toMatchObject({ at: 3, known: 2 });
    expect(catalogSnapshot(db)).toBe(before);
    expect(runs(db)).toEqual([1, 2, 3]);
  });

  it("rolls back a failed SQL migration with its version bump", () => {
    const db = fresh();
    const broken: SqliteMigration = {
      id: 2,
      name: "broken",
      up: "CREATE TABLE half (x); INSERT INTO missing VALUES (1);",
    };
    const f = failure(migrate(db, [MS[0] ?? broken, broken]));
    expect(f).toMatchObject({ kind: "migration_failed", id: 2 });
    expect(f.kind === "migration_failed" ? f.error : "").toContain("missing");
    expect(scalar(db, "PRAGMA user_version")).toBe(1);
    expect(tables(db)).not.toContain("half");
    expect(db.isTransaction).toBe(false);
  });

  it("rolls back a failed function migration with its version bump", () => {
    const db = fresh();
    const broken: SqliteMigration = {
      id: 1,
      name: "throws",
      up: (d) => {
        d.exec("CREATE TABLE half (x)");
        throw new Error("boom");
      },
    };
    expect(failure(migrate(db, [broken]))).toMatchObject({
      kind: "migration_failed",
      id: 1,
      error: "boom",
    });
    expect(scalar(db, "PRAGMA user_version")).toBe(0);
    expect(tables(db)).not.toContain("half");
  });

  it("rebuilds a parent table with foreignKeysOff and keeps its child rows", () => {
    const db = fresh();
    unwrap(migrate(db, PARENT_CHILD));
    expect(unwrap(migrate(db, [...PARENT_CHILD, REBUILD]))).toEqual({ from: 2, to: 3 });
    expect(scalar(db, "SELECT count(*) FROM tags")).toBe(3);
    expect(scalar(db, "SELECT count(*) FROM notes")).toBe(1);
    expect(scalar(db, "PRAGMA foreign_keys")).toBe(1);
    // The child's reference now points at the rebuilt table, enforced and cascading as before.
    expect(errcodeOf(() => db.exec("INSERT INTO tags VALUES (2, 'orphan')"))).toBe(
      SQLITE_CONSTRAINT,
    );
    db.exec("DELETE FROM notes WHERE id = 1");
    expect(scalar(db, "SELECT count(*) FROM tags")).toBe(0);
  });

  it("a frozen gate rejects writes, reads continue, and thaw restores them", () => {
    const db = fresh();
    unwrap(migrate(db, MS));
    const clock = fakeClock({ now: 1_000 });
    const gate = createWriteGate(db, clock);
    expect(gate.check().ok).toBe(true);
    expect(gate.freeze()).toEqual({ frozenAt: 1_000 });
    expect(gate.frozen).toBe(true);
    expect(failure(gate.check()).kind).toBe("frozen");
    // A writer that skipped check() is rejected by SQLite, not lost.
    expect(errcodeOf(() => db.exec("INSERT INTO runs VALUES (9)"))).toBe(SQLITE_READONLY);
    expect(errcodeOf(() => transaction(db, () => db.exec("INSERT INTO runs VALUES (9)")))).toBe(
      SQLITE_READONLY,
    );
    expect(runs(db)).toEqual([1, 2, 3]);
    // A consistent read through the helper's default mode, nested included, continues while frozen.
    expect(transaction(db, () => [...runs(db), ...transaction(db, () => runs(db))])).toEqual([
      1, 2, 3, 1, 2, 3,
    ]);
    gate.thaw();
    expect(gate.frozen).toBe(false);
    expect(gate.check().ok).toBe(true);
    db.exec("INSERT INTO runs VALUES (9)");
    expect(runs(db)).toEqual([1, 2, 3, 9]);
  });

  it("keeps the snapshot stable across creation order, formatting and comments", () => {
    const a = fresh();
    const b = fresh();
    unwrap(migrate(a, MS));
    unwrap(
      migrate(b, [
        {
          id: 3,
          name: "same schema, other order",
          up: `CREATE TABLE runs(id INTEGER NOT NULL);
               CREATE TABLE sessions (
                 token TEXT PRIMARY KEY, -- the bearer token
                 account INTEGER   REFERENCES accounts(id)
               );
               CREATE INDEX sessions_account ON sessions (account);
               /* accounts last */ CREATE TABLE accounts (id INTEGER PRIMARY KEY, email TEXT NOT NULL UNIQUE);`,
        },
      ]),
    );
    expect(catalogSnapshot(b)).toBe(catalogSnapshot(a));
    expect(catalogSnapshot(a)).toBe(catalogSnapshot(a));
    b.exec("ALTER TABLE accounts ADD COLUMN name TEXT");
    expect(catalogSnapshot(b)).not.toBe(catalogSnapshot(a));
  });
});

describe("file database", () => {
  it("is in WAL mode after open", () => {
    const db = openFile();
    expect(scalar(db, "PRAGMA journal_mode")).toBe("wal");
  });

  it("keeps the snapshot across a reopen", () => {
    const path = join(tempDir(), "app.db");
    const db = openFile({ path });
    unwrap(migrate(db, MS));
    const first = catalogSnapshot(db);
    db.close();
    expect(catalogSnapshot(openFile({ path }))).toBe(first);
  });

  it("leaves the file of a too_new database byte for byte as it was", () => {
    const path = join(tempDir(), "app.db");
    const db = openFile({ path });
    unwrap(migrate(db, MS));
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    const before = readFileSync(path);
    expect(failure(migrate(db, MS.slice(0, 2))).kind).toBe("too_new");
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    expect(readFileSync(path).equals(before)).toBe(true);
  });
});

/** Holds the write lock on `path` while a worker writes through openDatabase with `busyTimeoutMs`. */
async function writeUnderHeldLock(
  path: string,
  busyTimeoutMs: number,
): Promise<{ state: string; errcode?: number }> {
  const holder = openFile({ path, busyTimeoutMs: 0 });
  holder.exec("BEGIN IMMEDIATE");
  holder.exec("INSERT INTO t VALUES ('holder')");
  const worker = new Worker(new URL("./support/busy-writer.ts", import.meta.url), {
    workerData: { path, busyTimeoutMs },
    execArgv: ["--conditions=keel-source"],
  });
  try {
    return await new Promise((resolve, reject) => {
      worker.on("error", reject);
      worker.on("message", (m: { state: string; errcode?: number }) => {
        // With a busy timeout, release the lock once the worker is writing; without one, only after its
        // write has finished, so the write must have met the held lock.
        if (m.state === "writing" && busyTimeoutMs > 0) holder.exec("COMMIT");
        if (m.state !== "writing") resolve(m);
      });
    });
  } finally {
    if (holder.isTransaction) holder.exec("COMMIT");
    await worker.terminate();
  }
}

/**
 * Holds the write lock on a database still in rollback-journal mode while a worker opens it through
 * openDatabase. The lock is released only once the worker reports that the switch to WAL met it and is
 * waiting, so the open must have waited for the lock to succeed.
 */
async function openUnderHeldLock(path: string): Promise<{ state: string; journalMode?: unknown }> {
  const setup = new DatabaseSync(path);
  setup.exec("PRAGMA journal_mode = DELETE; CREATE TABLE t (who TEXT)");
  setup.close();
  const holder = track(new DatabaseSync(path));
  // In rollback-journal mode a COMMIT needs every reader gone, and the opener holds a read lock for an
  // instant on each try of the switch: the holder waits that out instead of failing with SQLITE_BUSY.
  holder.exec("PRAGMA busy_timeout = 10000");
  holder.exec("BEGIN IMMEDIATE");
  holder.exec("INSERT INTO t VALUES ('holder')");
  const worker = new Worker(new URL("./support/busy-opener.ts", import.meta.url), {
    workerData: { path, busyTimeoutMs: 10_000 },
    execArgv: ["--conditions=keel-source"],
  });
  try {
    return await new Promise((resolve, reject) => {
      worker.on("error", reject);
      worker.on("message", (m: { state: string; journalMode?: unknown }) => {
        if (m.state === "waiting") holder.exec("COMMIT");
        else resolve(m);
      });
    });
  } finally {
    if (holder.isTransaction) holder.exec("COMMIT");
    await worker.terminate();
  }
}

describe("busy_timeout", () => {
  it("lets the open wait out a write lock held during the switch to WAL", async () => {
    const path = join(tempDir(), "app.db");
    expect(await openUnderHeldLock(path)).toEqual({ state: "opened", journalMode: "wal" });
  });

  it("without it, a write under a held write lock fails with SQLITE_BUSY", async () => {
    const path = join(tempDir(), "app.db");
    openFile({ path }).exec("CREATE TABLE t (who TEXT)");
    expect(await writeUnderHeldLock(path, 0)).toEqual({ state: "failed", errcode: SQLITE_BUSY });
  });

  it("with it, the write waits for the lock and lands", async () => {
    const path = join(tempDir(), "app.db");
    const db = openFile({ path });
    db.exec("CREATE TABLE t (who TEXT)");
    expect(await writeUnderHeldLock(path, 10_000)).toEqual({ state: "done" });
    expect(
      db
        .prepare("SELECT who FROM t ORDER BY rowid")
        .all()
        .map((r) => r["who"]),
    ).toEqual(["holder", "worker"]);
  });
});
