import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { memoryLogger } from "@keel-kit/log/testing/logger";
import { isInvariantError } from "@keel-kit/result/invariant";
import { describe, expect, it } from "vitest";
import { type OpenOptions, openDatabase } from "../src/index.ts";
import { DEFAULTS, failure, openFile, scalar, tempDir, track } from "./support/files.ts";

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
