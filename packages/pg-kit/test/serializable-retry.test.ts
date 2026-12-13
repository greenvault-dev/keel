import type { BackoffPolicy } from "@keel-kit/base";
import { fakeClock } from "@keel-kit/base/testing/clock";
import { seededRandom } from "@keel-kit/base/testing/random";
import { isInvariantError } from "@keel-kit/result";
import type { Pool, PoolClient } from "pg";
import { describe, expect, it } from "vitest";
import { SERIALIZABLE_BACKOFF, withSettings, withTransaction } from "../src/index.ts";

class PgError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(`sqlstate ${code}`);
    this.code = code;
  }
}

/**
 * A pool whose transactions fail at COMMIT with the given codes, one per run, then commit. It records
 * every statement with the fake clock's time, and how many connections are checked out.
 */
function scriptedPool(failures: readonly string[], now: () => number) {
  const log: { at: number; sql: string }[] = [];
  let out = 0;
  let commits = 0;
  const client = {
    async query(sql: string) {
      log.push({ at: now(), sql });
      if (sql === "COMMIT") {
        const code = failures[commits++];
        if (code !== undefined) throw new PgError(code);
      }
      return { rows: [], rowCount: 0 };
    },
    on() {},
    removeListener() {},
    release() {
      out--;
    },
  };
  const pool = {
    async connect() {
      out++;
      return client;
    },
  };
  return {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the fake carries only what withSettings calls on a pg Pool and PoolClient
    pool: pool as unknown as Pool,
    log,
    checkedOut: () => out,
    beginsAt: () => log.filter((l) => l.sql.startsWith("BEGIN")).map((l) => l.at),
  };
}

const noop = async (_tx: PoolClient): Promise<void> => {};

describe("withSettings serializable retry", () => {
  it("pauses before each retry on the clock, growing as the policy says, with no connection held", async () => {
    const clock = fakeClock();
    const db = scriptedPool(["40001", "40P01", "40001"], () => clock.now());
    const backoff: BackoffPolicy = { baseMs: 100, maxMs: 250, jitter: "none" };
    const run = withSettings(db.pool, { "app.scope": "x" }, noop, {
      serializable: { retries: 3, backoff, clock, random: seededRandom(1) },
    });
    let settled = false;
    void run.then(() => {
      settled = true;
    });
    await clock.advance(0);
    expect(db.beginsAt()).toEqual([0]);
    expect(db.checkedOut()).toBe(0);
    await clock.advance(99);
    expect(db.beginsAt()).toEqual([0]);
    await clock.advance(1);
    expect(db.beginsAt()).toEqual([0, 100]);
    await clock.advance(200);
    expect(db.beginsAt()).toEqual([0, 100, 300]);
    expect(settled).toBe(false);
    // The third pause is capped at maxMs: 250, not 400.
    await clock.advance(249);
    expect(db.beginsAt()).toEqual([0, 100, 300]);
    await clock.advance(1);
    await run;
    expect(db.beginsAt()).toEqual([0, 100, 300, 550]);
    expect(db.checkedOut()).toBe(0);
  });

  it("keeps every default pause within equal jitter of a ceiling that starts at 20 ms and doubles", async () => {
    for (let seed = 1; seed <= 20; seed++) {
      const clock = fakeClock();
      const db = scriptedPool(["40001", "40001", "40001", "40001"], () => clock.now());
      const run = withSettings(db.pool, { "app.scope": "x" }, noop, {
        serializable: { retries: 4, clock, random: seededRandom(seed) },
      });
      await clock.advance(10_000);
      await run;
      const begins = db.beginsAt();
      const pauses = begins.slice(1).map((at, i) => at - (begins[i] ?? 0));
      expect(pauses).toHaveLength(4);
      pauses.forEach((p, i) => {
        const ceiling = Math.min(SERIALIZABLE_BACKOFF.maxMs, SERIALIZABLE_BACKOFF.baseMs * 2 ** i);
        expect(p).toBeGreaterThanOrEqual(ceiling / 2);
        expect(p).toBeLessThanOrEqual(ceiling);
      });
    }
  });

  it("rethrows the last failure once the budget is spent, after exactly that many pauses", async () => {
    const clock = fakeClock();
    const db = scriptedPool(["40001", "40001", "40001"], () => clock.now());
    const run = withSettings(db.pool, { "app.scope": "x" }, noop, {
      serializable: {
        retries: 2,
        backoff: { baseMs: 10, maxMs: 10, jitter: "none" },
        clock,
        random: seededRandom(1),
      },
    }).catch((e: unknown) => e);
    await clock.advance(1_000);
    expect(await run).toMatchObject({ code: "40001" });
    expect(db.beginsAt()).toEqual([0, 10, 20]);
    expect(clock.pending()).toBe(0);
  });

  it("does not pause or retry another failure", async () => {
    const clock = fakeClock();
    const db = scriptedPool(["23505"], () => clock.now());
    const run = withSettings(db.pool, { "app.scope": "x" }, noop, {
      serializable: { retries: 3, clock, random: seededRandom(1) },
    }).catch((e: unknown) => e);
    expect(await run).toMatchObject({ code: "23505" });
    expect(db.beginsAt()).toEqual([0]);
    expect(clock.pending()).toBe(0);
  });

  it("treats a policy with maxAttempts, or a malformed one, as a bug before any query", async () => {
    const clock = fakeClock();
    const db = scriptedPool([], () => clock.now());
    const call = (backoff: BackoffPolicy) =>
      withSettings(db.pool, { "app.scope": "x" }, noop, {
        serializable: { retries: 1, backoff, clock, random: seededRandom(1) },
      });
    const bug = (backoff: BackoffPolicy) =>
      call(backoff).catch((e: unknown) => isInvariantError(e));
    expect(await bug({ baseMs: 10, maxMs: 10, jitter: "none", maxAttempts: 3 })).toBe(true);
    expect(await bug({ baseMs: 10, maxMs: 5, jitter: "none" })).toBe(true);
    expect(db.log).toEqual([]);
  });
});

describe("withTransaction", () => {
  it("runs fn between BEGIN and COMMIT with no settings statement, honouring the isolation options", async () => {
    const clock = fakeClock();
    const plain = scriptedPool([], () => clock.now());
    const seen: string[] = [];
    expect(
      await withTransaction(plain.pool, async (tx) => {
        await tx.query("select 1");
        seen.push("fn");
        return 7;
      }),
    ).toBe(7);
    expect(plain.log.map((l) => l.sql)).toEqual(["BEGIN", "select 1", "COMMIT"]);
    expect(seen).toEqual(["fn"]);
    const snap = scriptedPool([], () => clock.now());
    await withTransaction(snap.pool, noop, { snapshot: true });
    expect(snap.log.map((l) => l.sql)).toEqual([
      "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY",
      "COMMIT",
    ]);
    expect(snap.checkedOut()).toBe(0);
  });

  it("retries a serializable run like withSettings does", async () => {
    const clock = fakeClock();
    const db = scriptedPool(["40001"], () => clock.now());
    const run = withTransaction(db.pool, noop, {
      serializable: {
        retries: 1,
        backoff: { baseMs: 10, maxMs: 10, jitter: "none" },
        clock,
        random: seededRandom(1),
      },
    });
    await clock.advance(10);
    await run;
    expect(db.beginsAt()).toEqual([0, 10]);
    expect(db.log.some((l) => l.sql.includes("set_config"))).toBe(false);
  });

  it("leaves withSettings refusing an empty settings map", async () => {
    const db = scriptedPool([], () => 0);
    expect(await withSettings(db.pool, {}, noop).catch((e: unknown) => isInvariantError(e))).toBe(
      true,
    );
    expect(db.log).toEqual([]);
  });
});
