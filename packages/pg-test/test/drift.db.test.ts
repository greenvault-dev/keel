// ./drift on a real server: the catalog snapshot (folded planes included), the snapshot gate, and RLS coverage.
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { Queryable } from "@keel-kit/pg-kit";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { catalogSnapshot, checkCatalog, rlsCoverage } from "../src/drift.ts";
import { type TestDatabase, testDatabase } from "../src/index.ts";
import { unique, withDb } from "./support.ts";

let db: TestDatabase;
const scratch = mkdtempSync(join(tmpdir(), "pg-test-snap-"));
let files = 0;

/** A file URL in a fresh folder of this file's scratch space. */
function snapshotFile(name: string): URL {
  const dir = join(scratch, String(++files));
  mkdirSync(dir);
  return pathToFileURL(join(dir, name));
}

beforeAll(async () => {
  db = await testDatabase({ reset: { schemas: { prefix: "t_" }, reseed: true } });
});
afterAll(async () => {
  rmSync(scratch, { recursive: true, force: true });
  await db.close();
});
afterEach(() => {
  vi.unstubAllEnvs();
});

function planeDdl(schema: string, extra = ""): string {
  return `create schema ${schema};
    create table ${schema}.note (id int primary key, body text not null default 'x', ref int);
    create index note_body on ${schema}.note (body) where ref is not null;
    create function ${schema}.touch() returns int language sql as 'select count(*)::int from ${schema}.note';
    create view ${schema}.bodies as select body from ${schema}.note;
    ${extra}`;
}

describe("catalogSnapshot", () => {
  it("writes the template's app schema as sorted lines with RLS, policies and columns", async () => {
    const text = await withDb(db.url, (c) => catalogSnapshot(c, { schemas: ["app"] }));
    expect(text.split("\n").slice(0, 3)).toEqual([
      "# schema app",
      "table item rls",
      "  column id bigint not null identity a",
    ]);
    expect(text).toContain(
      "  policy item_scope PERMISSIVE ALL to public using ((owner_scope = current_setting('app.scope'::text, true)))",
    );
    expect(text).toContain("sequence ticket");
    expect(text.endsWith("\n")).toBe(true);
    expect(await withDb(db.url, (c) => catalogSnapshot(c, { schemas: ["app"] }))).toBe(text);
  });

  it("folds plane schemas under one name, the same for one plane or three, and a differing plane adds lines", async () => {
    const prefix = `t_fold_${unique()}_`;
    const folded = { prefix, as: "{plane}" };
    await withDb(db.url, async (c) => {
      await c.query(planeDdl(`${prefix}a`));
      const one = await catalogSnapshot(c, { schemas: folded });
      await c.query(planeDdl(`${prefix}b`));
      await c.query(planeDdl(`${prefix}c`));
      const three = await catalogSnapshot(c, { schemas: folded });
      expect(three).toBe(one);
      expect(one).not.toContain(prefix);
      expect(one).toContain("{plane}");
      await c.query(planeDdl(`${prefix}d`, `alter table ${prefix}d.note add column extra int;`));
      const differing = await catalogSnapshot(c, { schemas: folded });
      expect(differing.split("\n").filter((l) => !one.includes(l))).toEqual([
        "  column extra integer",
      ]);
    });
  });

  it("applies normalize to every line last", async () => {
    const text = await withDb(db.url, (c) =>
      catalogSnapshot(c, {
        schemas: ["app"],
        normalize: (l) => l.replaceAll("app.scope", "{setting}"),
      }),
    );
    expect(text).toContain("current_setting('{setting}'::text, true)");
  });
});

/** Runs `ddl` in a fresh schema and returns its snapshot, with the schema written as `s`. */
async function snapshotOf(c: Queryable, schema: string, ddl: string): Promise<string> {
  await c.query(ddl.replaceAll("{s}", schema));
  return catalogSnapshot(c, { schemas: { prefix: schema, as: "s" } });
}

describe("catalogSnapshot object kinds", () => {
  it("writes triggers, enums, domains with their checks, ranges, composites, materialized views and partitions", async () => {
    const schema = `t_kinds_${unique()}`;
    const text = await withDb(db.url, (c) =>
      snapshotOf(
        c,
        schema,
        `create schema {s};
         create type {s}.mood as enum ('calm', 'rough');
         create domain {s}.positive as int not null default 1 check (value > 0);
         create type {s}.span as range (subtype = int4);
         create type {s}.pair as (a int, b text);
         create table {s}.t (id int primary key, m {s}.mood);
         create function {s}.bump() returns trigger language plpgsql as 'begin return new; end';
         create trigger t_bump before insert on {s}.t for each row execute function {s}.bump();
         create materialized view {s}.ids as select id from {s}.t;
         create table {s}.parted (id int not null, at date not null) partition by range (at);
         create table {s}.parted_1 partition of {s}.parted for values from ('2026-01-01') to ('2027-01-01');`,
      ),
    );
    const lines = text.split("\n");
    for (const line of [
      "type mood enum ('calm', 'rough')",
      "type positive domain integer not null default 1",
      "type positive constraint positive_check CHECK ((VALUE > 0))",
      "type span range of integer",
      "type pair composite (a integer, b text)",
      "  trigger t_bump CREATE TRIGGER t_bump BEFORE INSERT ON s.t FOR EACH ROW EXECUTE FUNCTION s.bump()",
      "materialized view ids",
      "  definition SELECT id FROM s.t;",
      "partitioned table parted",
      "  partition by RANGE (at)",
      "table parted_1",
      "  partition of s.parted FOR VALUES FROM ('2026-01-01') TO ('2027-01-01')",
    ]) {
      expect(lines).toContain(line);
    }
    expect(lines.find((l) => l.startsWith("function bump() "))).toMatch(
      /^function bump\(\) trigger sha256:[0-9a-f]{12}$/,
    );
  });

  it.each<[string, string, string]>([
    [
      "a function body",
      "create function {s}.f() returns int language sql as 'select 1';",
      "create or replace function {s}.f() returns int language sql as 'select 2';",
    ],
    [
      "a domain check",
      "create domain {s}.d as int constraint d_check check (value > 0);",
      "alter domain {s}.d drop constraint d_check; alter domain {s}.d add constraint d_check check (value > 100);",
    ],
    [
      "a composite type",
      "create type {s}.pair as (a int);",
      "alter type {s}.pair add attribute b text;",
    ],
    ["a table privilege", "create table {s}.t (id int);", "grant select on {s}.t to public;"],
    ["a column privilege", "create table {s}.t (id int);", "grant update (id) on {s}.t to public;"],
    ["a schema privilege", "", "grant usage on schema {s} to public;"],
    [
      "a partition bound",
      `create table {s}.p (id int not null) partition by range (id);
       create table {s}.p_1 partition of {s}.p for values from (0) to (10);`,
      `alter table {s}.p detach partition {s}.p_1;
       alter table {s}.p attach partition {s}.p_1 for values from (0) to (20);`,
    ],
  ])("changes with %s", async (_, create, change) => {
    const schema = `t_change_${unique()}`;
    await withDb(db.url, async (c) => {
      const before = await snapshotOf(c, schema, `create schema {s}; ${create}`);
      await c.query(change.replaceAll("{s}", schema));
      expect(await catalogSnapshot(c, { schemas: { prefix: schema, as: "s" } })).not.toBe(before);
    });
  });
});

describe("checkCatalog", () => {
  it("is missing at first, written on request, then clean; CI refuses an update", async () => {
    const file = snapshotFile("app.snapshot.txt");
    vi.stubEnv("CI", "");
    vi.stubEnv("KEEL_SNAPSHOT_UPDATE", "");
    await withDb(db.url, async (c) => {
      const missing = await checkCatalog(c, { schemas: ["app"], file });
      expect(!missing.ok && missing.error.kind).toBe("missing");
      vi.stubEnv("KEEL_SNAPSHOT_UPDATE", "1");
      expect(await checkCatalog(c, { schemas: ["app"], file })).toEqual({
        ok: true,
        value: { written: true },
      });
      expect(readFileSync(file, "utf8")).toBe(await catalogSnapshot(c, { schemas: ["app"] }));
      vi.stubEnv("KEEL_SNAPSHOT_UPDATE", "");
      expect(await checkCatalog(c, { schemas: ["app"], file })).toEqual({
        ok: true,
        value: { written: false },
      });
      vi.stubEnv("CI", "true");
      vi.stubEnv("KEEL_SNAPSHOT_UPDATE", "1");
      const refused = await checkCatalog(c, { schemas: ["app"], file });
      expect(!refused.ok && refused.error.kind).toBe("update_in_ci");
    });
  });

  it("reports drift after a schema change", async () => {
    const file = snapshotFile("s.txt");
    const schema = `t_gate_${unique()}`;
    vi.stubEnv("CI", "");
    await withDb(db.url, async (c) => {
      await c.query(`create schema ${schema}; create table ${schema}.a (id int)`);
      vi.stubEnv("KEEL_SNAPSHOT_UPDATE", "1");
      await checkCatalog(c, { schemas: [schema], file });
      vi.stubEnv("KEEL_SNAPSHOT_UPDATE", "");
      await c.query(`alter table ${schema}.a add column b text`);
      const drift = await checkCatalog(c, { schemas: [schema], file });
      expect(!drift.ok && drift.error.kind).toBe("drift");
      expect(!drift.ok && drift.error.kind === "drift" && drift.error.diff).toContain(
        "+   column b text",
      );
    });
  });
});

describe("rlsCoverage", () => {
  it("flags tables without RLS and new tables, and exemptions that no longer hold", async () => {
    await withDb(db.url, async (c) => {
      expect(await rlsCoverage(c, { schemas: ["app"], exempt: [] })).toEqual({
        missing: ["app.setting"],
        staleExemptions: [],
      });
      expect(await rlsCoverage(c, { schemas: ["app"], exempt: ["app.setting"] })).toEqual({
        missing: [],
        staleExemptions: [],
      });
      const schema = `t_rls_${unique()}`;
      await c.query(`create schema ${schema}; create table ${schema}.fresh (id int)`);
      expect(
        await rlsCoverage(c, {
          schemas: ["app", schema],
          exempt: ["app.setting", "app.item", "app.gone"],
        }),
      ).toEqual({ missing: [`${schema}.fresh`], staleExemptions: ["app.gone", "app.item"] });
    });
  });

  it("judges a partitioned table by its parent, never by its partitions", async () => {
    const schema = `t_rlsp_${unique()}`;
    await withDb(db.url, async (c) => {
      await c.query(`create schema ${schema};
        create table ${schema}.parted (id int not null) partition by range (id);
        alter table ${schema}.parted enable row level security;
        create table ${schema}.parted_1 partition of ${schema}.parted for values from (0) to (10);`);
      expect(await rlsCoverage(c, { schemas: [schema], exempt: [] })).toEqual({
        missing: [],
        staleExemptions: [],
      });
    });
  });
});
