import { join } from "node:path";
import { isInvariantError } from "@keel-kit/result/invariant";
import { describe, expect, it } from "vitest";
import { sqliteCodeOf, transaction } from "../src/index.ts";
import { memoryDatabase } from "../src/testing/database.ts";
import { errcodeOf, openFile, tempDir, track } from "./support/files.ts";

const SQLITE_BUSY = 5;

function db() {
  const d = track(memoryDatabase([]));
  d.exec("CREATE TABLE t (x INTEGER)");
  return d;
}
const xs = (d: ReturnType<typeof db>): unknown[] =>
  d
    .prepare("SELECT x FROM t ORDER BY rowid")
    .all()
    .map((r) => r["x"]);

function thrownBy(fn: () => unknown): unknown {
  try {
    fn();
  } catch (error) {
    return error;
  }
  return undefined;
}

describe("transaction", () => {
  it("passes a database error through, readable with sqliteCodeOf", () => {
    const d = db();
    d.exec("CREATE UNIQUE INDEX t_x ON t (x); INSERT INTO t VALUES (1)");
    const thrown = thrownBy(() => transaction(d, () => d.exec("INSERT INTO t VALUES (1)")));
    expect(sqliteCodeOf(thrown)).toBe("SQLITE_CONSTRAINT");
    expect(sqliteCodeOf(new Error("not from SQLite"))).toBeUndefined();
  });

  it("sqliteCodeOf reads only errors node:sqlite threw, not look-alikes", () => {
    const own = Object.assign(new Error("mine"), { errcode: SQLITE_BUSY });
    expect(sqliteCodeOf({ errcode: SQLITE_BUSY })).toBeUndefined();
    expect(sqliteCodeOf({ code: "ERR_SQLITE_ERROR", errcode: SQLITE_BUSY })).toBeUndefined();
    expect(sqliteCodeOf(own)).toBeUndefined();
  });

  it("commits and returns the callback's value", () => {
    const d = db();
    expect(transaction(d, () => d.exec("INSERT INTO t VALUES (1)") ?? "done")).toBe("done");
    expect(xs(d)).toEqual([1]);
    expect(d.isTransaction).toBe(false);
  });

  it("rolls back on a throw and rethrows the same error", () => {
    const d = db();
    const boom = new Error("boom");
    expect(
      thrownBy(() =>
        transaction(d, () => {
          d.exec("INSERT INTO t VALUES (1)");
          throw boom;
        }),
      ),
    ).toBe(boom);
    expect(xs(d)).toEqual([]);
    expect(d.isTransaction).toBe(false);
  });

  it("runs a nested call in a savepoint: an inner rollback keeps the outer work", () => {
    const d = db();
    transaction(d, () => {
      d.exec("INSERT INTO t VALUES (1)");
      thrownBy(() =>
        transaction(d, () => {
          d.exec("INSERT INTO t VALUES (2)");
          throw new Error("inner");
        }),
      );
      transaction(d, () => d.exec("INSERT INTO t VALUES (3)"));
    });
    expect(xs(d)).toEqual([1, 3]);
  });

  it("an outer rollback undoes a released savepoint", () => {
    const d = db();
    thrownBy(() =>
      transaction(d, () => {
        transaction(d, () => d.exec("INSERT INTO t VALUES (1)"));
        throw new Error("outer");
      }),
    );
    expect(xs(d)).toEqual([]);
  });

  it("treats a returned promise as a bug and rolls back", () => {
    const d = db();
    const thrown = thrownBy(() =>
      transaction(d, () => {
        d.exec("INSERT INTO t VALUES (1)");
        return Promise.resolve();
      }),
    );
    expect(isInvariantError(thrown)).toBe(true);
    expect(xs(d)).toEqual([]);
    expect(d.isTransaction).toBe(false);
  });

  it("treats a callback that commits the transaction itself as a bug", () => {
    const d = db();
    const thrown = thrownBy(() =>
      transaction(d, () => {
        d.exec("INSERT INTO t VALUES (1)");
        d.exec("COMMIT");
      }),
    );
    expect(isInvariantError(thrown)).toBe(true);
    expect(d.isTransaction).toBe(false);
  });

  it("treats a nested callback that ends the outer transaction as a bug", () => {
    const d = db();
    const thrown = thrownBy(() =>
      transaction(d, () => {
        transaction(d, () => d.exec("ROLLBACK"));
      }),
    );
    expect(isInvariantError(thrown)).toBe(true);
    expect(d.isTransaction).toBe(false);
  });

  it("opens a deferred transaction on a query-only connection, so reads go through", () => {
    const d = db();
    d.exec("INSERT INTO t VALUES (1)");
    d.exec("PRAGMA query_only = ON");
    expect(transaction(d, () => xs(d))).toEqual([1]);
    expect(transaction(d, () => xs(d), "immediate")).toEqual([1]);
  });

  it("immediate takes the write lock at BEGIN; deferred waits for the first write", () => {
    const path = join(tempDir(), "app.db");
    const a = openFile({ path, busyTimeoutMs: 0 });
    const b = openFile({ path, busyTimeoutMs: 0 });
    a.exec("CREATE TABLE t (x)");
    transaction(a, () => {
      expect(errcodeOf(() => b.exec("BEGIN IMMEDIATE"))).toBe(SQLITE_BUSY);
    });
    transaction(
      a,
      () => {
        b.exec("BEGIN IMMEDIATE");
        b.exec("COMMIT");
      },
      "deferred",
    );
  });
});
