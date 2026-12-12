import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { memoryLogger } from "@keel-kit/log/testing/logger";
import type { Result } from "@keel-kit/result";
import { isInvariantError } from "@keel-kit/result/invariant";
import { describe, expect, expectTypeOf, it } from "vitest";
import { type OpenFailure, type OpenOptions, openDatabase } from "../src/index.ts";
import { DEFAULTS, failure, openFile, scalar, tempDir, track } from "./support/files.ts";

/** A database in rollback-journal mode whose write lock another connection holds until the test ends. */
function lockedRollbackDatabase(): string {
  const path = join(tempDir(), "app.db");
  const setup = new DatabaseSync(path);
  setup.exec("PRAGMA journal_mode = DELETE; CREATE TABLE t (x)");
  setup.close();
  const holder = track(new DatabaseSync(path));
  holder.exec("BEGIN IMMEDIATE; INSERT INTO t VALUES (1)");
  return path;
}

describe("openDatabase sets the pragmas", () => {
  it("applies busy_timeout, synchronous NORMAL and foreign_keys on", () => {
    const db = openFile({ busyTimeoutMs: 1_234, synchronous: "NORMAL", foreignKeys: true });
    expect(scalar(db, "PRAGMA busy_timeout")).toBe(1_234);
    expect(scalar(db, "PRAGMA synchronous")).toBe(1);
    expect(scalar(db, "PRAGMA foreign_keys")).toBe(1);
  });

  it("applies synchronous FULL and foreign_keys off", () => {
    const db = openFile({ synchronous: "FULL", foreignKeys: false });
    expect(scalar(db, "PRAGMA synchronous")).toBe(2);
    expect(scalar(db, "PRAGMA foreign_keys")).toBe(0);
  });

  it("opens a WAL database read-only, and writes fail", () => {
    const path = join(tempDir(), "app.db");
    openFile({ path }).exec("CREATE TABLE t (x)");
    const ro = openFile({ path, readOnly: true });
    expect(scalar(ro, "PRAGMA journal_mode")).toBe("wal");
    expect(() => ro.exec("INSERT INTO t VALUES (1)")).toThrow();
  });

  it("logs the open", () => {
    const logger = memoryLogger();
    const path = join(tempDir(), "app.db");
    const r = openDatabase({ ...DEFAULTS, path }, logger);
    if (r.ok) track(r.value);
    expect(logger.lines).toMatchObject([{ level: "info", event: "sqlite.opened", path }]);
  });
});

describe("openDatabase returns unusable", () => {
  it("for a missing directory", () => {
    const path = join(tempDir(), "missing", "app.db");
    expect(failure(openDatabase({ ...DEFAULTS, path }))).toMatchObject({
      kind: "unusable",
      path,
      code: "SQLITE_CANTOPEN",
    });
  });

  it("for a file that is not a database, and logs it", () => {
    const path = join(tempDir(), "app.db");
    writeFileSync(path, "x".repeat(4_096));
    const logger = memoryLogger();
    expect(failure(openDatabase({ ...DEFAULTS, path }, logger))).toMatchObject({
      kind: "unusable",
      code: "SQLITE_NOTADB",
    });
    expect(logger.lines).toMatchObject([
      { level: "warn", event: "sqlite.open_failed", code: "SQLITE_NOTADB" },
    ]);
  });

  it("for a read-only open of a database outside WAL", () => {
    const path = join(tempDir(), "app.db");
    const plain = new DatabaseSync(path);
    plain.exec("CREATE TABLE t (x)");
    plain.close();
    expect(failure(openDatabase({ ...DEFAULTS, path, readOnly: true }))).toMatchObject({
      kind: "unusable",
      code: "SQLITE_READONLY",
    });
  });

  it("for a read-only open of a missing file", () => {
    const path = join(tempDir(), "app.db");
    expect(failure(openDatabase({ ...DEFAULTS, path, readOnly: true }))).toMatchObject({
      kind: "unusable",
      code: "SQLITE_CANTOPEN",
    });
  });
});

describe("openDatabase returns busy, a short-lived state", () => {
  it("when another connection holds the write lock past a busy timeout of 0", () => {
    const path = lockedRollbackDatabase();
    const logger = memoryLogger();
    // A clock that stands still: the measured wait is then exactly 0 on any machine.
    const clock = { now: (): number => 0 };
    expect(
      failure(openDatabase({ ...DEFAULTS, path, busyTimeoutMs: 0, clock }, logger)),
    ).toMatchObject({
      kind: "busy",
      path,
      waitedMs: 0,
    });
    expect(logger.lines).toMatchObject([
      { level: "warn", event: "sqlite.open_failed", code: "SQLITE_BUSY", waitedMs: 0 },
    ]);
  });

  it("once busyTimeoutMs has passed on the clock, after waiting and trying again", () => {
    const path = lockedRollbackDatabase();
    // 1 ms left after the first attempt: one short wait for the lock, a second attempt, then time is up.
    const times = [0, 4_999, 5_000];
    const clock = { now: (): number => times.shift() ?? 5_000 };
    const logger = memoryLogger();
    expect(failure(openDatabase({ ...DEFAULTS, path, clock }, logger))).toMatchObject({
      kind: "busy",
      waitedMs: 5_000,
    });
    expect(logger.lines).toMatchObject([
      { level: "info", event: "sqlite.open_waiting", code: "SQLITE_BUSY" },
      { level: "warn", event: "sqlite.open_failed", code: "SQLITE_BUSY" },
    ]);
    expect(times).toEqual([]);
  });

  it("names only the kinds it returns", () => {
    expectTypeOf<OpenFailure["kind"]>().toEqualTypeOf<"unusable" | "busy">();
    expectTypeOf(openDatabase).returns.toEqualTypeOf<Result<DatabaseSync, OpenFailure>>();
  });
});

describe("openDatabase treats bad options as bugs", () => {
  const cases: readonly [string, Partial<OpenOptions>][] = [
    ["an in-memory path", { path: ":memory:" }],
    ["an empty path", { path: "" }],
    ["a negative busy timeout", { busyTimeoutMs: -1 }],
    ["a fractional busy timeout", { busyTimeoutMs: 1.5 }],
  ];
  it.each(cases)("%s", (_, o) => {
    let thrown: unknown;
    try {
      openDatabase({ ...DEFAULTS, path: join(tempDir(), "app.db"), ...o });
    } catch (error) {
      thrown = error;
    }
    expect(isInvariantError(thrown)).toBe(true);
  });
});
