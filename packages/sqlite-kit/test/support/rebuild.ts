// The table rebuild of SQLite's ALTER TABLE recipe, on a parent table whose child cascades on delete.
import type { SqliteMigration } from "../../src/index.ts";

/** A parent table, a child with ON DELETE CASCADE, and three child rows of one parent. */
export const PARENT_CHILD: readonly SqliteMigration[] = [
  {
    id: 1,
    name: "notes and tags",
    up: `CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT);
         CREATE TABLE tags (note_id INTEGER NOT NULL REFERENCES notes(id) ON DELETE CASCADE, tag TEXT);`,
  },
  {
    id: 2,
    name: "rows",
    up: "INSERT INTO notes VALUES (1, 'a'); INSERT INTO tags VALUES (1, 'x'), (1, 'y'), (1, 'z');",
  },
];

/** SQLite's table rebuild: new table, copy, drop the old one, rename. */
export const REBUILD: SqliteMigration = {
  id: 3,
  name: "notes body not null",
  foreignKeysOff: true,
  up: `CREATE TABLE notes_new (id INTEGER PRIMARY KEY, body TEXT NOT NULL DEFAULT '');
       INSERT INTO notes_new SELECT id, coalesce(body, '') FROM notes;
       DROP TABLE notes;
       ALTER TABLE notes_new RENAME TO notes;`,
};
