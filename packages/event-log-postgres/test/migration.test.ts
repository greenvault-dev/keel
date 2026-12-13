// The log migration and the name checks, without a database.
import { readFileSync } from "node:fs";
import {
  checkBodyText as checkBody,
  checkName,
  checkScope,
  MAX_NAME_BYTES,
} from "@keel-kit/event-log";
import { isInvariantError } from "@keel-kit/result";
import { describe, expect, it } from "vitest";
import { logMigration, type PgLogNames } from "../src/index.ts";
import { logTables } from "../src/names.ts";
import { noticePayload } from "../src/wakeups.ts";
import { FIXTURE_MIGRATION, NAMES } from "./support.ts";

const thrown = (fn: () => unknown): unknown => {
  try {
    fn();
  } catch (e) {
    return e;
  }
  return undefined;
};

describe("logMigration", () => {
  it("matches the fixture the CI gate lints with Squawk", () => {
    // Regenerate with: node --conditions=keel-source -e 'import("./test/support.ts").then((m) =>
    // process.stdout.write(m.FIXTURE_MIGRATION.sql))' > test/fixtures/log-migration.sql
    const fixture = readFileSync(new URL("./fixtures/log-migration.sql", import.meta.url), "utf8");
    expect(FIXTURE_MIGRATION.sql).toBe(fixture);
    expect(FIXTURE_MIGRATION.transactional).toBe(true);
  });

  it("adds no row-level security unless asked", () => {
    const m = logMigration(NAMES, { id: "0001_log" });
    expect(m.sql).not.toContain("row level security");
    expect(m.sql).toContain('create table "elog"."log_entries" (');
  });

  it("quotes every name, so reserved words work as names", () => {
    const m = logMigration(
      { schema: "user", entries: "order", heads: "table", producers: "select", channel: "group" },
      { id: "0001_log", rls: { setting: "app.scope", roles: ["user"] } },
    );
    for (const fragment of [
      'create schema if not exists "user";',
      'create table "user"."table" (',
      'create unique index "order_scope_key" on "user"."order"',
      'create policy "select_scope" on "user"."select" to "user"',
    ]) {
      expect(m.sql).toContain(fragment);
    }
  });

  it.each([
    ["a setting without a dot", { setting: "scope", roles: ["app"] }],
    ["a quote in the setting", { setting: "app.sc'ope", roles: ["app"] }],
    ["no roles", { setting: "app.scope", roles: [] }],
    ["a reserved role", { setting: "app.scope", roles: ["pg_app"] }],
    ["a role that needs quoting", { setting: "app.scope", roles: ['app"; drop table x; --'] }],
  ])("refuses %s", (_label, rls) => {
    expect(isInvariantError(thrown(() => logMigration(NAMES, { id: "0001_log", rls })))).toBe(true);
  });
});

describe("PgLogNames", () => {
  const hostile: [string, Partial<PgLogNames>][] = [
    ["an upper-case schema", { schema: "Elog" }],
    ["a dotted table", { entries: "elog.entries" }],
    ["a quote", { heads: 'heads"; drop table x; --' }],
    ["an entries name too long for its index names", { entries: "e".repeat(54) }],
    ["a heads name too long for its policy name", { heads: "h".repeat(58) }],
    ["an empty channel", { channel: "" }],
    ["two tables of one name", { heads: "log_entries" }],
  ];
  it.each(hostile)("refuses %s", (_label, change) => {
    expect(isInvariantError(thrown(() => logTables({ ...NAMES, ...change })))).toBe(true);
  });

  it("accepts the longest names its derived names allow", () => {
    expect(() =>
      logTables({ ...NAMES, entries: "e".repeat(53), heads: "h".repeat(57) }),
    ).not.toThrow();
  });
});

describe("checkScope", () => {
  // Two bytes in UTF-8, so the boundary falls inside a multi-byte character.
  const wide = "\u00e4";
  it.each([
    ["empty", ""],
    ["one byte over the limit", "x".repeat(MAX_NAME_BYTES - 1) + wide],
    ["holding U+0000", "a\u0000b"],
    ["holding a lone high surrogate", "a\ud800b"],
    ["holding a lone low surrogate", "\udc00"],
  ])("refuses a scope %s", (_label, scope) => {
    expect(isInvariantError(thrown(() => checkScope(scope)))).toBe(true);
  });

  it.each([
    ["at the byte limit", "x".repeat(MAX_NAME_BYTES - 2) + wide],
    ["with a surrogate pair", "thread \ud83d\ude00"],
    ["with any other text", "account:42/thread \u00e4"],
  ])("accepts a scope %s", (_label, scope) => {
    expect(checkScope(scope)).toBe(scope);
  });

  it("keeps the widest notification of the longest scope under Postgres's 8000 bytes", () => {
    // U+0001 is one byte that JSON escapes to six.
    const scope = "\u0001".repeat(MAX_NAME_BYTES);
    const payload = noticePayload({
      scope: checkScope(scope),
      seq: Number.MAX_SAFE_INTEGER,
      reset: true,
    });
    expect(Buffer.byteLength(payload, "utf8")).toBeLessThan(8000);
  });
});

describe("checkName and checkBody", () => {
  it("names the field in the refusal", () => {
    expect(thrown(() => checkName("", "a key"))).toMatchObject({
      message: "a key must be a non-empty string",
    });
  });

  it.each([
    ["U+0000 in a string", { type: "t", text: "x\u0000y" }],
    ["a lone surrogate in a string", { type: "t", text: "x\ud800y" }],
    ["U+0000 in a property name", { type: "t", nested: { "a\u0000": 1 } }],
    ["a lone surrogate in an array", { type: "t", list: ["ok", "\udfff"] }],
  ])("refuses %s", (_label, body) => {
    expect(isInvariantError(thrown(() => checkBody(body)))).toBe(true);
  });

  it("accepts any other JSON", () => {
    expect(() =>
      checkBody({ type: "t", list: [1, null, true, { "\u00e4": "\ud83d\ude00" }] }),
    ).not.toThrow();
  });
});
