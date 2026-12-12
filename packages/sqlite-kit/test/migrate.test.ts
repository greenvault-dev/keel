import { fakeClock } from "@keel-kit/base/testing/clock";
import { isInvariantError } from "@keel-kit/result/invariant";
import { describe, expect, it } from "vitest";
import { createWriteGate, migrate, type SqliteMigration, transaction } from "../src/index.ts";
import { memoryDatabase } from "../src/testing/database.ts";
import { failure, scalar, track, unwrap } from "./support/files.ts";

const one: SqliteMigration = { id: 1, name: "one", up: "CREATE TABLE one (x)" };

function thrownBy(fn: () => unknown): unknown {
  try {
    fn();
  } catch (error) {
    return error;
  }
  return undefined;
}

describe("migrate", () => {
  it("allows gaps between ascending ids", () => {
    const db = track(memoryDatabase([]));
    const ten: SqliteMigration = { id: 10, name: "ten", up: "CREATE TABLE ten (x)" };
    expect(unwrap(migrate(db, [one, ten]))).toEqual({ from: 0, to: 10 });
    expect(scalar(db, "PRAGMA user_version")).toBe(10);
  });

  it("returns current for an empty list on a new database", () => {
    expect(unwrap(migrate(track(memoryDatabase([])), []))).toEqual({ from: 0, to: 0 });
  });

  it("returns frozen with migrations pending on a frozen connection, and runs after thaw", () => {
    const db = track(memoryDatabase([]));
    const gate = createWriteGate(db, fakeClock());
    gate.freeze();
    expect(failure(migrate(db, [one])).kind).toBe("frozen");
    gate.thaw();
    expect(unwrap(migrate(db, [one]))).toEqual({ from: 0, to: 1 });
    gate.freeze();
    expect(unwrap(migrate(db, [one]))).toEqual({ from: 1, to: 1 });
  });

  const bugs: readonly [string, readonly SqliteMigration[]][] = [
    ["an id of 0", [{ ...one, id: 0 }]],
    ["a fractional id", [{ ...one, id: 1.5 }]],
    ["a repeated id", [one, { ...one, name: "again" }]],
    ["descending ids", [{ ...one, id: 2 }, one]],
  ];
  it.each(bugs)("throws an InvariantError for %s", (_, ms) => {
    expect(isInvariantError(thrownBy(() => migrate(track(memoryDatabase([])), ms)))).toBe(true);
  });

  it("throws an InvariantError inside an open transaction", () => {
    const db = track(memoryDatabase([]));
    expect(isInvariantError(thrownBy(() => transaction(db, () => migrate(db, [one]))))).toBe(true);
  });

  it("throws an InvariantError for an async up, rolled back", () => {
    const db = track(memoryDatabase([]));
    const asyncUp: SqliteMigration = {
      id: 1,
      name: "async",
      // oxlint-disable-next-line typescript/no-misused-promises -- the misuse under test
      up: async (d) => {
        d.exec("CREATE TABLE half (x)");
      },
    };
    expect(isInvariantError(thrownBy(() => migrate(db, [asyncUp])))).toBe(true);
    expect(scalar(db, "PRAGMA user_version")).toBe(0);
    expect(scalar(db, "SELECT count(*) FROM sqlite_schema WHERE name = 'half'")).toBe(0);
  });

  it("throws an InvariantError for a function up that commits, without bumping the version", () => {
    const db = track(memoryDatabase([]));
    const commits: SqliteMigration = {
      id: 1,
      name: "commits",
      up: (d) => {
        d.exec("CREATE TABLE early (x)");
        d.exec("COMMIT");
      },
    };
    expect(isInvariantError(thrownBy(() => migrate(db, [commits])))).toBe(true);
    expect(scalar(db, "PRAGMA user_version")).toBe(0);
    expect(scalar(db, "PRAGMA temp.user_version")).toBe(0);
    expect(db.isTransaction).toBe(false);
  });

  it("throws an InvariantError for a SQL up that commits and then fails, not migration_failed", () => {
    const db = track(memoryDatabase([]));
    const commits: SqliteMigration = {
      id: 1,
      name: "commits then fails",
      up: "CREATE TABLE early (x); COMMIT; CREATE TABLE late (y); INSERT INTO missing VALUES (1);",
    };
    const thrown = thrownBy(() => migrate(db, [commits]));
    expect(isInvariantError(thrown)).toBe(true);
    expect(scalar(db, "PRAGMA user_version")).toBe(0);
    expect(scalar(db, "PRAGMA temp.user_version")).toBe(0);
  });

  it("returns migration_failed for a migration SQLite rolled back by itself", () => {
    const db = track(memoryDatabase([]));
    const raises: SqliteMigration = {
      id: 1,
      name: "raise rollback",
      up: `CREATE TABLE t (x);
           CREATE TRIGGER t_refuses BEFORE INSERT ON t BEGIN SELECT RAISE(ROLLBACK, 'refused'); END;
           INSERT INTO t VALUES (1);`,
    };
    expect(failure(migrate(db, [raises]))).toMatchObject({ kind: "migration_failed", id: 1 });
    expect(db.isTransaction).toBe(false);
    expect(scalar(db, "PRAGMA user_version")).toBe(0);
    expect(scalar(db, "SELECT count(*) FROM sqlite_schema WHERE name = 't'")).toBe(0);
  });

  it("memoryDatabase throws an InvariantError for a failing migration", () => {
    const bad: SqliteMigration = { id: 1, name: "bad", up: "CREATE TABLE" };
    expect(isInvariantError(thrownBy(() => memoryDatabase([bad])))).toBe(true);
  });
});

describe("createWriteGate", () => {
  it("freeze is idempotent and keeps the first time", async () => {
    const clock = fakeClock({ now: 5 });
    const gate = createWriteGate(track(memoryDatabase([])), clock);
    gate.freeze();
    await clock.advance(10);
    expect(gate.freeze()).toEqual({ frozenAt: 5 });
    gate.thaw();
    gate.thaw();
    expect(gate.freeze()).toEqual({ frozenAt: 15 });
  });

  it("refuses a second gate on the same connection", () => {
    const db = track(memoryDatabase([]));
    createWriteGate(db, fakeClock());
    expect(isInvariantError(thrownBy(() => createWriteGate(db, fakeClock())))).toBe(true);
  });
});
