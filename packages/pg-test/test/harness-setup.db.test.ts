// createGlobalSetup against the suite's own server, under a prefix of its own: the template reused or rebuilt
// by fingerprint, the stale sweep, and the teardown.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { type Clock, systemClock } from "@keel-kit/base";
import { quoteIdentifier } from "@keel-kit/pg-kit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { TestProject } from "vitest/node";
import {
  createGlobalSetup,
  type HarnessContext,
  type HarnessOptions,
  testDatabase,
} from "../src/index.ts";
import { cloneName, formatMark, templateName } from "../src/names.ts";
import { databaseUrl } from "../src/server.ts";
import { adminUrlOf, client, unique, withDb } from "./support.ts";

let admin: string;
const prefix = `t_self_${unique()}`;
const HOUR = 3_600_000;

beforeAll(async () => {
  const db = await testDatabase({ reset: "none" });
  admin = adminUrlOf(db.url);
  await db.close();
});

const scratch = mkdtempSync(join(tmpdir(), "pg-test-self-"));
let dirs = 0;

afterAll(async () => {
  rmSync(scratch, { recursive: true, force: true });
  await withDb(admin, async (c) => {
    const { rows } = await c.query<{ datname: string }>(
      "select datname from pg_database where starts_with(datname, $1)",
      [prefix],
    );
    for (const r of rows)
      await c.query(`drop database ${quoteIdentifier(r.datname, "db")} with (force)`);
  });
});

function migrationsDir(sql: string): URL {
  const dir = join(scratch, String(++dirs));
  mkdirSync(dir);
  writeFileSync(join(dir, "0001.sql"), sql);
  return pathToFileURL(`${dir}/`);
}

function harness(fingerprint: URL, o: { now?: number; over?: Partial<HarnessOptions> } = {}) {
  const migrated: string[] = [];
  const base = systemClock();
  const clock: Clock = o.now === undefined ? base : { ...base, now: () => o.now ?? 0 };
  const options: HarnessOptions = {
    prefix,
    provision: { url: admin },
    allowRemote: false,
    async migrate(url) {
      migrated.push(url);
      const sql = readFileSync(new URL("0001.sql", fingerprint), "utf8");
      await withDb(url, (c) => c.query(sql));
    },
    fingerprint: [fingerprint],
    staleAfterMs: 6 * HOUR,
    clock,
    ...o.over,
  };
  let provided: HarnessContext | undefined;
  const project: Pick<TestProject, "provide"> = {
    provide: (key, value) => {
      if (key === "keelPgTest") provided = value;
    },
  };
  return {
    migrated,
    run: () => createGlobalSetup(options)(project),
    context: (): HarnessContext => {
      if (provided === undefined) throw new Error("nothing was provided");
      return provided;
    },
  };
}

const databases = () =>
  withDb(admin, async (c) =>
    (
      await c.query<{ datname: string }>(
        "select datname from pg_database where starts_with(datname, $1) order by 1",
        [prefix],
      )
    ).rows.map((r) => r.datname),
  );

describe("createGlobalSetup", () => {
  const first = migrationsDir(
    "create schema s; create table s.t (id int); insert into s.t values (1);",
  );

  it("builds the template once and reuses it while the fingerprint holds", async () => {
    const one = harness(first);
    const teardown = await one.run();
    await teardown();
    expect(one.migrated).toHaveLength(1);
    const template = one.context().template;
    expect(template).toMatch(new RegExp(`^${prefix}_t_[0-9a-f]{16}$`));
    expect(one.context().seeds.tables.map((t) => t.qualified)).toEqual(["s.t"]);

    const two = harness(first);
    await (await two.run())();
    expect(two.migrated).toEqual([]);
    expect(two.context().template).toBe(template);
    expect(two.context().seeds).toEqual(one.context().seeds);
  });

  it("builds a new template when an input changes, and leaves the old one for the sweep", async () => {
    const before = harness(first);
    await (await before.run())();
    const changed = harness(
      migrationsDir("create schema s; create table s.t (id int, extra int);"),
    );
    await (await changed.run())();
    expect(changed.migrated).toHaveLength(1);
    expect(changed.context().template).not.toBe(before.context().template);
    expect(await databases()).toEqual(
      [before.context().template, changed.context().template].toSorted(),
    );
  });

  it.each([
    ["rebuilds a template marked building", "building" as const, 1],
    ["reuses a template marked ready", "ready" as const, 0],
  ])("%s with the same fingerprint", async (_, state, builds) => {
    const h = harness(first);
    await (await h.run())();
    const { template, fingerprint } = h.context();
    await withDb(admin, (c) =>
      c.query(
        `comment on database ${template} is '${formatMark({ fingerprint, state, usedAt: 1 })}'`,
      ),
    );
    const again = harness(first);
    await (await again.run())();
    expect(again.migrated).toHaveLength(builds);
  });

  it("sweeps only this prefix's stale clones and templates, never the live template or a foreign name", async () => {
    const now = Date.now() + 100 * HOUR;
    const old = (now - 7 * HOUR).toString(36);
    const recent = (now - HOUR).toString(36);
    const oldFp = "e".repeat(64);
    const names = {
      staleClone: `${prefix}_c_${old}_abcdef_w1`,
      freshClone: `${prefix}_c_${recent}_abcdef_w1`,
      staleTemplate: templateName(prefix, oldFp),
      foreign: `${prefix}x_c_${old}_abcdef_w1`,
      lookalike: `${prefix}_cache`,
    };
    const busyClone = `${prefix}_c_${old}_bcdefg_w1`;
    await withDb(admin, async (c) => {
      for (const n of [...Object.values(names), busyClone])
        await c.query(`create database ${quoteIdentifier(n, "db")}`);
      await c.query(
        `comment on database ${names.staleTemplate} is '${formatMark({ fingerprint: oldFp, state: "ready", usedAt: now - 7 * HOUR })}'`,
      );
    });
    // Someone is still connected to one stale clone: it is skipped, never forced.
    const session = await client(databaseUrl(admin, busyClone));
    try {
      const h = harness(first, { now });
      const teardown = await h.run();
      const left = await databases();
      expect(left).not.toContain(names.staleClone);
      expect(left).not.toContain(names.staleTemplate);
      for (const kept of [
        names.freshClone,
        names.foreign,
        names.lookalike,
        busyClone,
        h.context().template,
      ]) {
        expect(left).toContain(kept);
      }
      await teardown();
    } finally {
      await session.end();
    }
  });

  it("never sweeps a template another run is still using, however old its mark", async () => {
    const running = harness(migrationsDir("create schema s; create table s.long_run (id int);"));
    const stopRunning = await running.run();
    try {
      const { template, fingerprint } = running.context();
      const now = Date.now() + 100 * HOUR;
      await withDb(admin, (c) =>
        c.query(
          `comment on database ${template} is '${formatMark({ fingerprint, state: "ready", usedAt: now - 7 * HOUR })}'`,
        ),
      );
      const other = harness(first, { now });
      await (await other.run())();
      expect(await databases()).toContain(template);
    } finally {
      await stopRunning();
    }
  });

  it("drops this run's clones at teardown, connected or not", async () => {
    const h = harness(first);
    const teardown = await h.run();
    const ctx = h.context();
    const clone = cloneName(prefix, ctx.salt, "7");
    await withDb(admin, (c) => c.query(`create database ${clone} template ${ctx.template}`));
    await withDb(databaseUrl(admin, clone), async () => {
      await teardown();
    });
    expect(await databases()).not.toContain(clone);
  });

  it.each<[string, Partial<HarnessOptions>, RegExp]>([
    [
      "a server setting that differs",
      { serverSettings: { search_path: "nowhere" } },
      /search_path: wanted nowhere, found /,
    ],
    [
      "a connection budget the server cannot meet",
      { maxConnectionsBudget: { workers: 100, poolMax: 10 } },
      /needs 1005 connections/,
    ],
  ])("fails setup on %s of a given server, before building anything", async (_, over, message) => {
    const h = harness(migrationsDir("create schema never;"), { over });
    await expect(h.run()).rejects.toThrow(message);
    expect(h.migrated).toEqual([]);
  });
});
