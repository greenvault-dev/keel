import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { defineMigration, sqlDir } from "../src/migrate.ts";
import { throwsInvariant } from "./support.ts";

const sha256 = (s: string): string => createHash("sha256").update(s, "utf8").digest("hex");

describe("sqlDir", () => {
  let dir = "";
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "pg-kit-sqldir-"));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("reads .sql files in byte order of their names and ignores everything else", () => {
    writeFileSync(join(dir, "b_second.sql"), "select 2;\n");
    writeFileSync(join(dir, "B_upper.sql"), "select 0;\n");
    writeFileSync(join(dir, "a_first.sql"), "select 1;\n");
    writeFileSync(join(dir, "notes.md"), "not sql");
    mkdirSync(join(dir, "c_folder.sql"));
    expect(sqlDir(pathToFileURL(`${dir}/`)).map((m) => m.id)).toEqual([
      "B_upper",
      "a_first",
      "b_second",
    ]);
  });

  it("marks the no-transaction header and checksums the LF-normalised text", () => {
    writeFileSync(join(dir, "001.sql"), "create table t (x int);\r\n");
    writeFileSync(
      join(dir, "002.sql"),
      "-- migrate: no-transaction\ncreate index concurrently i on t (x);\n",
    );
    const [first, second] = sqlDir(pathToFileURL(dir));
    expect(first).toEqual({
      id: "001",
      sql: "create table t (x int);\n",
      transactional: true,
      checksum: sha256("create table t (x int);\n"),
    });
    expect(second?.transactional).toBe(false);
  });

  it("treats a missing folder as a bug", () => {
    throwsInvariant(() => sqlDir(pathToFileURL(join(dir, "missing"))));
  });
});

describe("defineMigration", () => {
  it("gives one checksum for CRLF and LF copies of the same file", () => {
    const lf = defineMigration({ id: "001", sql: "select 1;\nselect 2;\n" });
    const crlf = defineMigration({ id: "001", sql: "select 1;\r\nselect 2;\r\n" });
    expect(crlf.checksum).toBe(lf.checksum);
  });

  it("changes the checksum when the text changes", () => {
    expect(defineMigration({ id: "1", sql: "select 1;" }).checksum).not.toBe(
      defineMigration({ id: "1", sql: "select 2;" }).checksum,
    );
  });

  it("reads the marker only on the first line", () => {
    expect(
      defineMigration({ id: "1", sql: "select 1;\n-- migrate: no-transaction\n" }).transactional,
    ).toBe(true);
  });

  it("refuses an id that is not a plain name", () => {
    throwsInvariant(() => defineMigration({ id: "../x", sql: "select 1;" }));
  });
});

const noTx = (body: string) => () =>
  defineMigration({ id: "1", sql: `-- migrate: no-transaction\n${body}` });

describe("a no-transaction migration", () => {
  it("is refused with a second statement, which would run in an implicit transaction", () => {
    throwsInvariant(
      noTx("create index concurrently a on t (x);\ncreate index concurrently b on t (y);\n"),
    );
    throwsInvariant(noTx("select 1; select 2"));
  });

  it("may end in semicolons, whitespace and comments", () => {
    expect(
      noTx("create index concurrently a on t (x);;\n-- done\n/* really */\n")().transactional,
    ).toBe(false);
  });

  it("does not count a semicolon inside literals, quoted names, comments or dollar quotes", () => {
    for (const body of [
      "comment on table t is 'a; b';",
      "comment on table t is 'it''s; fine';",
      "comment on table t is E'a\\'; b';",
      'create index concurrently "a;b" on t (x);',
      "create index concurrently a on t (x) /* one; /* nested; */ two; */;",
      "do $body$ begin perform 1; perform 2; end $body$;",
      "do $$ begin perform 1; end $$;",
      "create function f() returns int language sql begin atomic select 1; end;",
    ]) {
      expect(noTx(body)().transactional).toBe(false);
    }
  });

  it("leaves a transactional migration with many statements alone", () => {
    expect(defineMigration({ id: "1", sql: "select 1; select 2;" }).transactional).toBe(true);
  });
});
