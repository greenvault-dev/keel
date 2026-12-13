// The tables of one log, as a pg-kit Migration the app adds to its own runner.
import { checkUnreserved, quoteIdentifier, settingsStatement } from "@keel-kit/pg-kit";
import { defineMigration, type Migration } from "@keel-kit/pg-kit/migrate";
import { InvariantError } from "@keel-kit/result";
import { logTables, type PgLogNames } from "./names.ts";

/**
 * The migration that creates a log's tables:
 *
 * - heads: one row per scope (epoch, seq, floor, size, gone_at), the lock every writer takes;
 * - entries: the collapsed entries, primary key (scope, seq), one row per key (unique (scope, key)
 *   where key is not null), an index on (scope, pos) for windows, a generated `type` column, and the
 *   rows prune keeps for keyed entries: body null, rev and pos kept, `removed` set for a tombstone;
 * - producers: each producer's last landed batch and when it was last seen.
 *
 * Every name is quoted, so a reserved word works as one.
 *
 * With `rls`, every table gets ENABLE and FORCE ROW LEVEL SECURITY (so the owner is held to it too)
 * and one policy per table for the listed roles: a row is visible and writable only when its scope
 * equals the transaction's `setting` (a dotted custom setting such as `app.scope`).
 */
export function logMigration(
  n: PgLogNames,
  o: { id: string; rls?: { setting: string; roles: readonly string[] } },
): Migration {
  const t = logTables(n);
  const { entries, heads, producers } = t.names;
  const sql = [
    `-- The tables of the event log ${t.entries}: one head row per scope, the collapsed entries and`,
    "-- each producer's last batch.",
    `create schema if not exists ${t.schema};`,
    "",
    `create table ${t.heads} (`,
    "  scope text primary key,",
    "  epoch text not null,",
    "  seq bigint not null default 0,",
    "  floor bigint not null default 0,",
    "  size bigint not null default 0,",
    "  gone_at timestamptz",
    ");",
    "",
    `create table ${t.entries} (`,
    "  scope text not null,",
    "  seq bigint not null,",
    "  pos bigint not null,",
    "  key text,",
    "  rev bigint,",
    "  field text,",
    "  at timestamptz not null,",
    "  v bigint not null,",
    "  body jsonb,",
    "  removed boolean,",
    "  type text generated always as (body ->> 'type') stored,",
    "  primary key (scope, seq)",
    ");",
    "",
    `create unique index ${t.derived(entries, "_scope_key")} on ${t.entries} (scope, key) where key is not null;`,
    `create index ${t.derived(entries, "_scope_pos")} on ${t.entries} (scope, pos);`,
    "",
    `create table ${t.producers} (`,
    "  scope text not null,",
    "  producer text not null,",
    "  last_batch bigint not null,",
    "  seen_at timestamptz not null,",
    "  primary key (scope, producer)",
    ");",
  ];
  if (o.rls !== undefined) {
    // pg-kit's rule for a custom setting name; the statement itself is not used.
    settingsStatement({ [o.rls.setting]: "x" });
    if (o.rls.roles.length === 0) throw new InvariantError("rls.roles names at least one role");
    const roles = o.rls.roles
      .map((r) => quoteIdentifier(checkUnreserved(r, "an rls role"), "an rls role"))
      .join(", ");
    const match = `scope = current_setting('${o.rls.setting}', true)`;
    for (const [name, table] of [
      [heads, t.heads],
      [entries, t.entries],
      [producers, t.producers],
    ] as const) {
      sql.push(
        "",
        `alter table ${table} enable row level security;`,
        `alter table ${table} force row level security;`,
        `create policy ${t.derived(name, "_scope")} on ${table} to ${roles}`,
        `  using (${match})`,
        `  with check (${match});`,
      );
    }
  }
  return defineMigration({ id: o.id, sql: `${sql.join("\n")}\n` });
}
