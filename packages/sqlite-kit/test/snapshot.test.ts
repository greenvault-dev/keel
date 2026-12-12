import { describe, expect, it } from "vitest";
import { catalogSnapshot } from "../src/index.ts";
import { normalizeSql, tableParts } from "../src/snapshot.ts";
import { memoryDatabase } from "../src/testing/database.ts";
import { track } from "./support/files.ts";

describe("normalizeSql", () => {
  it("drops comments and collapses whitespace outside quotes", () => {
    expect(
      normalizeSql(
        "CREATE  TABLE t(\n  a TEXT DEFAULT 'x  -- y', -- note\n  /* b */ b \"c  d\"\n)",
      ),
    ).toBe("CREATE TABLE t( a TEXT DEFAULT 'x  -- y', b \"c  d\" )");
  });
});

describe("tableParts", () => {
  it("splits at top-level commas only and keeps the options", () => {
    expect(
      tableParts(
        "CREATE TABLE t (a NUMERIC(10, 2), b TEXT CHECK (b IN ('x,y', 'z')), PRIMARY KEY (a, b)) STRICT, WITHOUT ROWID",
      ),
    ).toEqual({
      items: ["a NUMERIC(10, 2)", "b TEXT CHECK (b IN ('x,y', 'z'))", "PRIMARY KEY (a, b)"],
      options: "STRICT, WITHOUT ROWID",
    });
  });
});

describe("catalogSnapshot", () => {
  it("writes version, tables, indexes, views and triggers in that order, sorted by name", () => {
    const db = track(
      memoryDatabase([
        {
          id: 4,
          name: "schema",
          up: `CREATE TABLE notes (id INTEGER PRIMARY KEY AUTOINCREMENT, body TEXT NOT NULL UNIQUE) STRICT;
               CREATE TABLE b_tags (note INTEGER REFERENCES notes(id), tag TEXT);
               CREATE INDEX tags_by_tag ON b_tags (tag);
               CREATE VIEW recent AS SELECT id FROM notes;
               CREATE TRIGGER notes_touch AFTER INSERT ON notes BEGIN SELECT 1; END;
               CREATE VIRTUAL TABLE search USING fts5(body);`,
        },
      ]),
    );
    expect(catalogSnapshot(db)).toBe(
      [
        "user_version 4",
        "table b_tags",
        "  note INTEGER REFERENCES notes(id)",
        "  tag TEXT",
        "table notes STRICT",
        "  id INTEGER PRIMARY KEY AUTOINCREMENT",
        "  body TEXT NOT NULL UNIQUE",
        "table search",
        "  CREATE VIRTUAL TABLE search USING fts5(body)",
        "index tags_by_tag on b_tags",
        "  CREATE INDEX tags_by_tag ON b_tags (tag)",
        "view recent",
        "  CREATE VIEW recent AS SELECT id FROM notes",
        "trigger notes_touch on notes",
        "  CREATE TRIGGER notes_touch AFTER INSERT ON notes BEGIN SELECT 1; END",
        "",
      ].join("\n"),
    );
  });

  it("keeps the case of the stored SQL as written", () => {
    const upper = track(
      memoryDatabase([{ id: 1, name: "v", up: "CREATE VIEW v AS SELECT 1 AS x" }]),
    );
    const lower = track(
      memoryDatabase([{ id: 1, name: "v", up: "create view v as select 1 as x" }]),
    );
    expect(catalogSnapshot(lower)).toContain("CREATE VIEW v as select 1 as x");
    expect(catalogSnapshot(lower)).not.toBe(catalogSnapshot(upper));
  });

  it("changes with user_version", () => {
    const db = track(memoryDatabase([]));
    const before = catalogSnapshot(db);
    db.exec("PRAGMA user_version = 1");
    expect(catalogSnapshot(db)).not.toBe(before);
  });
});
