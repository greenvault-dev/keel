import { fakeClock } from "@keel-kit/base/testing/clock";
import type { Result } from "@keel-kit/result";
import { isInvariantError } from "@keel-kit/result/invariant";
import { describe, expect, expectTypeOf, it } from "vitest";
import {
  createWriteGate,
  type FrozenFailure,
  type MigrateFailure,
  migrate,
  type SqliteMigration,
  transaction,
} from "../src/index.ts";
import { memoryDatabase } from "../src/testing/database.ts";
import { failure, openFile, scalar, track, unwrap } from "./support/files.ts";
import { PARENT_CHILD, REBUILD } from "./support/rebuild.ts";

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

const tags = (db: ReturnType<typeof memoryDatabase>): unknown =>
  scalar(db, "SELECT count(*) FROM tags");

const guardTriggers = (db: ReturnType<typeof memoryDatabase>): unknown =>
  scalar(db, "SELECT count(*) FROM temp.sqlite_schema WHERE type = 'trigger'");

describe("migrate with foreignKeysOff", () => {
  it("is needed: without it the same rebuild is a bug, rolled back before its cascade lands", () => {
    const db = track(memoryDatabase(PARENT_CHILD));
    const thrown = thrownBy(() =>
      migrate(db, [...PARENT_CHILD, { ...REBUILD, foreignKeysOff: false }]),
    );
    expect(isInvariantError(thrown)).toBe(true);
    expect(String(thrown)).toContain("tags references it ON DELETE CASCADE");
    expect(scalar(db, "PRAGMA user_version")).toBe(2);
    expect(tags(db)).toBe(3);
    expect(guardTriggers(db)).toBe(0);
  });

  it("refuses a function up that switches foreign_keys itself and rebuilds, keeping the child rows", () => {
    const db = track(memoryDatabase(PARENT_CHILD));
    const sets: SqliteMigration = {
      ...REBUILD,
      foreignKeysOff: false,
      up: (d) => {
        d.exec("PRAGMA foreign_keys = OFF");
        d.exec(String(REBUILD.up));
      },
    };
    expect(isInvariantError(thrownBy(() => migrate(db, [...PARENT_CHILD, sets])))).toBe(true);
    expect(scalar(db, "PRAGMA user_version")).toBe(2);
    expect(tags(db)).toBe(3);
    expect(scalar(db, "PRAGMA foreign_keys")).toBe(1);
  });

  it("refuses a rebuild that renames the parent away first and drops it later", () => {
    const db = track(memoryDatabase(PARENT_CHILD));
    const renamesFirst: SqliteMigration = {
      ...REBUILD,
      foreignKeysOff: false,
      up: `ALTER TABLE notes RENAME TO notes_old;
           CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT NOT NULL DEFAULT '');
           INSERT INTO notes SELECT id, coalesce(body, '') FROM notes_old;
           DROP TABLE notes_old;`,
    };
    expect(isInvariantError(thrownBy(() => migrate(db, [...PARENT_CHILD, renamesFirst])))).toBe(
      true,
    );
    expect(tags(db)).toBe(3);
  });

  const allowed: readonly [string, string][] = [
    ["a cascade from a DELETE the migration asks for", "DELETE FROM notes WHERE id = 1"],
    ["a rename of the parent", "ALTER TABLE notes RENAME TO notes_renamed"],
    ["dropping the child, then the parent", "DROP TABLE tags; DROP TABLE notes;"],
    [
      "the pragma's text inside a string literal",
      "INSERT INTO notes VALUES (2, 'PRAGMA foreign_keys = OFF')",
    ],
  ];
  it.each(allowed)("lets through %s, and leaves no guard behind", (_, up) => {
    const db = track(memoryDatabase(PARENT_CHILD));
    expect(unwrap(migrate(db, [...PARENT_CHILD, { id: 3, name: "allowed", up }]))).toEqual({
      from: 2,
      to: 3,
    });
    expect(guardTriggers(db)).toBe(0);
  });

  it("leaves no guard behind when a migration commits on its own", () => {
    const db = track(memoryDatabase(PARENT_CHILD));
    const commits: SqliteMigration = { id: 3, name: "commits", up: "COMMIT" };
    expect(isInvariantError(thrownBy(() => migrate(db, [...PARENT_CHILD, commits])))).toBe(true);
    expect(guardTriggers(db)).toBe(0);
  });

  it("throws an InvariantError for SQL that sets foreign_keys itself, without running it", () => {
    const db = track(memoryDatabase(PARENT_CHILD));
    const sets: SqliteMigration = {
      ...REBUILD,
      foreignKeysOff: false,
      up: `PRAGMA main.foreign_keys = OFF; ${String(REBUILD.up)}`,
    };
    expect(isInvariantError(thrownBy(() => migrate(db, [...PARENT_CHILD, sets])))).toBe(true);
    expect(scalar(db, "PRAGMA user_version")).toBe(2);
    expect(tags(db)).toBe(3);
  });

  it("returns migration_failed for a rebuild that leaves rows without a parent, rolled back", () => {
    const db = track(memoryDatabase(PARENT_CHILD));
    const loses: SqliteMigration = {
      ...REBUILD,
      up: "CREATE TABLE notes_new (id INTEGER PRIMARY KEY, body TEXT); DROP TABLE notes; ALTER TABLE notes_new RENAME TO notes;",
    };
    const f = failure(migrate(db, [...PARENT_CHILD, loses]));
    expect(f).toMatchObject({ kind: "migration_failed", id: 3 });
    expect(f.kind === "migration_failed" ? f.error : "").toContain("3 row(s) of tags -> notes");
    expect(scalar(db, "PRAGMA user_version")).toBe(2);
    expect(scalar(db, "SELECT count(*) FROM notes")).toBe(1);
    expect(tags(db)).toBe(3);
    expect(scalar(db, "PRAGMA foreign_keys")).toBe(1);
  });

  it("leaves foreign keys off on a connection opened without them", () => {
    const db = openFile({ foreignKeys: false });
    unwrap(migrate(db, [...PARENT_CHILD, REBUILD]));
    expect(scalar(db, "PRAGMA foreign_keys")).toBe(0);
    expect(tags(db)).toBe(3);
  });
});

describe("failure types", () => {
  it("name only the kinds each call returns", () => {
    expectTypeOf<MigrateFailure["kind"]>().toEqualTypeOf<
      "too_new" | "migration_failed" | "frozen"
    >();
    expectTypeOf(migrate).returns.toEqualTypeOf<
      Result<{ from: number; to: number }, MigrateFailure>
    >();
    expectTypeOf<FrozenFailure["kind"]>().toEqualTypeOf<"frozen">();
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

  it("names the time of the freeze in the frozen message", () => {
    const gate = createWriteGate(track(memoryDatabase([])), fakeClock({ now: 0 }));
    gate.freeze();
    expect(failure(gate.check()).message).toBe("writes are frozen since 1970-01-01T00:00:00.000Z");
  });

  it("refuses a second gate on the same connection", () => {
    const db = track(memoryDatabase([]));
    createWriteGate(db, fakeClock());
    expect(isInvariantError(thrownBy(() => createWriteGate(db, fakeClock())))).toBe(true);
  });
});
