import { systemRandom } from "@keel-kit/base";
import { randomEpoch } from "@keel-kit/event-log";
import { invariant } from "@keel-kit/result";
import type { SqliteMigration } from "@keel-kit/sqlite-kit";

export interface Tables {
  heads: string;
  entries: string;
  producers: string;
  byKey: string;
  byPos: string;
}

/** Only these checked, quoted identifiers go into SQL. All values use bound parameters. */
export function tables(prefix: string): Tables {
  invariant(
    typeof prefix === "string" &&
      /^[a-z_][a-z0-9_]*$/.test(prefix) &&
      !prefix.startsWith("sqlite_") &&
      prefix !== "sqlite",
    "A log prefix must be a lower-case SQLite identifier outside the reserved sqlite_ namespace",
  );
  return {
    heads: `"${prefix}_heads"`,
    entries: `"${prefix}_entries"`,
    producers: `"${prefix}_producers"`,
    byKey: `"${prefix}_entries_scope_key"`,
    byPos: `"${prefix}_entries_scope_pos"`,
  };
}

/** Add this migration to the application's ordered sqlite-kit migration list. */
export function sqliteLogMigration(o: { prefix: string; id: number }): SqliteMigration {
  const t = tables(o.prefix);
  return {
    id: o.id,
    name: `${o.prefix} event log`,
    up(db) {
      db.exec(`
        CREATE TABLE ${t.heads} (
          scope TEXT PRIMARY KEY,
          epoch TEXT NOT NULL,
          seq INTEGER NOT NULL DEFAULT 0,
          floor INTEGER NOT NULL DEFAULT 0,
          size INTEGER NOT NULL DEFAULT 0,
          gone_at REAL
        ) STRICT;
        CREATE TABLE ${t.entries} (
          scope TEXT NOT NULL,
          seq INTEGER NOT NULL,
          pos INTEGER NOT NULL,
          key TEXT,
          rev INTEGER,
          field TEXT,
          at REAL NOT NULL,
          v INTEGER NOT NULL,
          body TEXT,
          removed INTEGER,
          type TEXT GENERATED ALWAYS AS (json_extract(body, '$.type')) STORED,
          PRIMARY KEY (scope, seq)
        ) STRICT;
        CREATE UNIQUE INDEX ${t.byKey} ON ${t.entries} (scope, key) WHERE key IS NOT NULL;
        CREATE INDEX ${t.byPos} ON ${t.entries} (scope, pos);
        CREATE TABLE ${t.producers} (
          scope TEXT NOT NULL,
          producer TEXT NOT NULL,
          last_batch INTEGER NOT NULL,
          seen_at REAL NOT NULL,
          PRIMARY KEY (scope, producer)
        ) STRICT;
      `);
      // checkScope reserves the empty string. Its head gives unwritten scopes a durable
      // initial epoch even on a frozen connection. A fresh migration draws a fresh epoch.
      db.prepare(`INSERT INTO ${t.heads} (scope, epoch) VALUES ('', ?)`).run(
        randomEpoch(systemRandom)(),
      );
    },
  };
}
