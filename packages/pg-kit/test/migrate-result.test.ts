import { fakeClock } from "@keel-kit/base/testing/clock";
import { memoryLogger } from "@keel-kit/log/testing/logger";
import { isInvariantError } from "@keel-kit/result";
import { Client, type ClientBase } from "pg";
import { describe, expect, it } from "vitest";
import {
  type Applier,
  callbackApplier,
  type MigrateResult,
  runMigrations,
  waitForMigrations,
} from "../src/migrate.ts";
import { rowsOf } from "./support.ts";

/**
 * A Client that never connects: the runner's own statements are answered by a script. Appliers
 * here are plain objects, so the client sees the lock, unlock, rollback and INVALID-index queries,
 * and the session timeouts of a callbackApplier. `abort()` puts the session in a failed transaction,
 * as an applier does that throws inside its own BEGIN: every statement but ROLLBACK then fails with
 * 25P02, as on Postgres. `breakUnlock` makes the unlock fail as on a broken connection.
 */
function scriptedClient(o: {
  lockFree: (attempt: number) => boolean;
  invalid?: string[];
  breakUnlock?: boolean;
}) {
  const log: string[] = [];
  let tries = 0;
  let aborted = false;
  const query = async (text: string) => {
    if (text === "ROLLBACK") {
      log.push("rollback");
      aborted = false;
      return { rows: [], rowCount: null };
    }
    if (aborted) {
      throw Object.assign(
        new Error(
          "current transaction is aborted, commands ignored until end of transaction block",
        ),
        { code: "25P02" },
      );
    }
    if (text.includes("pg_try_advisory_lock")) {
      tries++;
      log.push("try");
      return { rows: rowsOf([{ locked: o.lockFree(tries) }]), rowCount: 1 };
    }
    if (text.includes("pg_advisory_unlock")) {
      if (o.breakUnlock === true) throw new Error("Connection terminated unexpectedly");
      log.push("unlock");
      return { rows: rowsOf([{ ok: true }]), rowCount: 1 };
    }
    if (text === "select 'pending'") return { rows: [], rowCount: 1 };
    if (text.includes("pg_index")) {
      return { rows: rowsOf((o.invalid ?? []).map((name) => ({ name }))), rowCount: 0 };
    }
    if (text.includes("current_setting('lock_timeout')")) {
      return { rows: rowsOf([{ lock: "0", statement: "0" }]), rowCount: 1 };
    }
    if (text.includes("set_config('lock_timeout'")) {
      log.push("timeouts");
      return { rows: rowsOf([{}]), rowCount: 1 };
    }
    throw new Error(`unexpected statement: ${text}`);
  };
  const abort = (): void => {
    aborted = true;
  };
  return { client: Object.assign(new Client(), { query }), log, abort };
}

interface FakeApplier extends Applier {
  readonly calls: string[];
}

function applier(
  name: string,
  o: { pending: string[]; drift?: string[]; fail?: Error; before?: () => void },
): FakeApplier {
  const calls: string[] = [];
  let pending = [...o.pending];
  return {
    name,
    calls,
    // Reads the session like a ledger applier, so a pending check fails while it is aborted.
    async pending(c) {
      calls.push("pending");
      await c.query("select 'pending'");
      return pending;
    },
    async apply() {
      calls.push("apply");
      o.before?.();
      if (o.fail !== undefined) {
        pending = pending.slice(1);
        throw o.fail;
      }
      const done = pending;
      pending = [];
      return done;
    },
    ...(o.drift === undefined
      ? {}
      : {
          async drift() {
            calls.push("drift");
            return o.drift ?? [];
          },
        }),
  };
}

const run = (
  client: ClientBase,
  appliers: readonly Applier[],
  clock = fakeClock(),
  lockWaitMs = 0,
  lockKey = 42n,
  logger = memoryLogger(),
): Promise<MigrateResult> =>
  runMigrations({
    connection: { client },
    lockKey,
    appliers,
    lockWaitMs,
    lockTimeout: "5s",
    statementTimeout: "1min",
    clock,
    logger,
  });

describe("runMigrations result", () => {
  it("is current when nothing is pending, and unlocks", async () => {
    const { client, log } = scriptedClient({ lockFree: () => true });
    expect(await run(client, [applier("a", { pending: [] })])).toEqual({ status: "current" });
    expect(log).toEqual(["try", "unlock"]);
  });

  it("lists the applied ids of every applier in order", async () => {
    const { client } = scriptedClient({ lockFree: () => true });
    const result = await run(client, [
      applier("a", { pending: ["a1", "a2"] }),
      applier("b", { pending: [] }),
      applier("c", { pending: ["c1"] }),
    ]);
    expect(result).toEqual({ status: "applied", ids: ["a1", "a2", "c1"] });
  });

  it("stops at drift in any applier before applying anything", async () => {
    const { client } = scriptedClient({ lockFree: () => true });
    const first = applier("a", { pending: ["a1"], drift: [] });
    const second = applier("b", { pending: [], drift: ["b0"] });
    expect(await run(client, [first, second])).toEqual({ status: "drift", ids: ["b0"] });
    expect(first.calls).toEqual(["drift"]);
  });

  it("names the applier, the failed id, the error, what was applied and the INVALID indexes", async () => {
    const { client } = scriptedClient({ lockFree: () => true, invalid: ["items_name"] });
    const failure = Object.assign(new Error("canceling statement due to lock timeout"), {
      code: "55P03",
    });
    const logger = memoryLogger();
    const result = await run(
      client,
      [
        applier("a", { pending: ["a1"] }),
        applier("b", { pending: ["b1", "b2", "b3"], fail: failure }),
      ],
      fakeClock(),
      0,
      42n,
      logger,
    );
    expect(result).toEqual({
      status: "failed",
      applier: "b",
      id: "b2",
      error: "55P03: canceling statement due to lock timeout",
      applied: ["a1", "b1"],
      invalidIndexes: ["items_name"],
    });
    // b1 committed before b2 failed: the log says so as well as the result.
    expect(
      logger.lines.filter((l) => l.event === "pg.migrate.applied").map((l) => [l.applier, l.ids]),
    ).toEqual([
      ["a", ["a1"]],
      ["b", ["b1"]],
    ]);
    expect(logger.lines.find((l) => l.event === "pg.migrate.failed")).toMatchObject({
      applied: ["a1", "b1"],
    });
  });

  it("keeps the ids applied by earlier appliers when a later one cannot be read", async () => {
    const { client } = scriptedClient({ lockFree: () => true });
    const unreadable: Applier = {
      name: "b",
      pending: async () => {
        throw Object.assign(new Error("permission denied for schema meta"), { code: "42501" });
      },
      apply: async () => [],
    };
    expect(await run(client, [applier("a", { pending: ["a1"] }), unreadable])).toEqual({
      status: "failed",
      applier: "b",
      error: "42501: permission denied for schema meta",
      applied: ["a1"],
      invalidIndexes: [],
    });
  });

  it("rolls back a failed transaction an applier left, then reports its id and unlocks", async () => {
    const { client, log, abort } = scriptedClient({ lockFree: () => true, invalid: ["ix"] });
    const failure = Object.assign(new Error('relation "users" already exists'), {
      code: "42P07",
    });
    const result = await run(client, [
      applier("a", { pending: ["a1", "a2"], fail: failure, before: abort }),
    ]);
    expect(result).toEqual({
      status: "failed",
      applier: "a",
      id: "a2",
      error: '42P07: relation "users" already exists',
      applied: ["a1"],
      invalidIndexes: ["ix"],
    });
    expect(log.at(-1)).toBe("unlock");
  });

  it("keeps a callbackApplier's own error when its migrator left the session aborted", async () => {
    const { client, log, abort } = scriptedClient({ lockFree: () => true });
    const result = await run(client, [
      callbackApplier({
        name: "orm",
        pending: async () => ["m1"],
        apply: async () => {
          abort();
          throw Object.assign(new Error('relation "users" already exists'), { code: "42P07" });
        },
      }),
    ]);
    expect(result).toMatchObject({
      status: "failed",
      applier: "orm",
      error: '42P07: relation "users" already exists',
    });
    // The session timeouts are set, put back after the rollback, and the lock is released.
    expect(log).toEqual([
      "try",
      "timeouts",
      "rollback",
      "timeouts",
      "rollback",
      "rollback",
      "unlock",
    ]);
  });

  it("reports a run whose lock was not released as failed, with what it applied", async () => {
    const { client } = scriptedClient({ lockFree: () => true, breakUnlock: true });
    expect(await run(client, [applier("a", { pending: ["a1"] })])).toEqual({
      status: "failed",
      applier: "",
      error: "Connection terminated unexpectedly",
      applied: ["a1"],
      invalidIndexes: [],
    });
  });

  it("refuses a lock key outside int64 as a bug, before any query", async () => {
    const { client, log } = scriptedClient({ lockFree: () => true });
    const thrown = await run(client, [], fakeClock(), 0, 2n ** 63n).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(isInvariantError(thrown)).toBe(true);
    expect(log).toEqual([]);
  });

  it("refuses a lock key outside int64 before connecting, so even an unreachable URL throws", async () => {
    // Nothing listens on port 1: were the key checked after connecting, this would be a `failed`
    // result for the refused connection instead of the bug.
    const thrown = await runMigrations({
      connection: { directUrl: "postgres://app@127.0.0.1:1/app" },
      lockKey: 2n ** 63n,
      appliers: [],
      lockWaitMs: 0,
      lockTimeout: "5s",
      statementTimeout: "1min",
      clock: fakeClock(),
    }).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(isInvariantError(thrown)).toBe(true);
  });

  it("gives up at once with lockWaitMs 0 and touches no applier", async () => {
    const { client, log } = scriptedClient({ lockFree: () => false });
    const a = applier("a", { pending: ["a1"] });
    expect(await run(client, [a])).toEqual({ status: "lock_wait_exceeded" });
    expect(log).toEqual(["try"]);
    expect(a.calls).toEqual([]);
  });

  it("polls the lock on the clock until lockWaitMs has passed", async () => {
    const clock = fakeClock();
    const { client, log } = scriptedClient({ lockFree: () => false });
    const pending = run(client, [applier("a", { pending: ["a1"] })], clock, 250);
    await clock.advance(250);
    expect(await pending).toEqual({ status: "lock_wait_exceeded" });
    expect(log).toEqual(["try", "try", "try", "try"]);
  });

  it("proceeds once the lock is granted while waiting", async () => {
    const clock = fakeClock();
    const { client, log } = scriptedClient({ lockFree: (attempt) => attempt === 3 });
    const pending = run(client, [applier("a", { pending: ["a1"] })], clock, 1_000);
    await clock.advance(200);
    expect(await pending).toEqual({ status: "applied", ids: ["a1"] });
    expect(log).toEqual(["try", "try", "try", "unlock"]);
  });
});

describe("waitForMigrations", () => {
  const noQueries = {
    query: async () => ({ rows: [], rowCount: 0 }),
  };

  it("returns ok at once when nothing is pending", async () => {
    const result = await waitForMigrations({
      q: noQueries,
      appliers: [applier("a", { pending: [] })],
      timeoutMs: 0,
      clock: fakeClock(),
    });
    expect(result.ok).toBe(true);
  });

  it("returns pending with the first pending applier's ids after the timeout", async () => {
    const clock = fakeClock();
    const waiting = waitForMigrations({
      q: noQueries,
      appliers: [applier("a", { pending: [] }), applier("b", { pending: ["b1"] })],
      timeoutMs: 2_500,
      clock,
    });
    await clock.advance(2_400);
    let settled = false;
    void waiting.then(() => {
      settled = true;
    });
    await clock.advance(0);
    expect(settled).toBe(false);
    await clock.advance(100);
    const result = await waiting;
    expect(result.ok ? undefined : result.error).toMatchObject({
      kind: "pending",
      applier: "b",
      ids: ["b1"],
    });
  });

  it("returns ok once another process has applied them", async () => {
    const clock = fakeClock();
    const a = applier("a", { pending: ["a1"] });
    const waiting = waitForMigrations({ q: noQueries, appliers: [a], timeoutMs: 10_000, clock });
    await clock.advance(1_000);
    const { client } = scriptedClient({ lockFree: () => true });
    await run(client, [a]);
    await clock.advance(1_000);
    expect((await waiting).ok).toBe(true);
  });
});
