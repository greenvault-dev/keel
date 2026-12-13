// Shared by this package's tests: the fixture log names and migrations, the app role, and the RLS
// transaction the store runs in.
import type { TypedBody } from "@keel-kit/event-log";
import { withSettings } from "@keel-kit/pg-kit";
import type { Migration } from "@keel-kit/pg-kit/migrate";
import type { Pool } from "pg";
import { logMigration, type PgLogNames } from "../src/index.ts";
import type { PgLogStoreOptions } from "../src/store.ts";

/** The login role the store runs as in these tests; row-level security applies to it. */
export const APP_ROLE = "keel_elpg_app";
/** A role without login and outside every policy, made the tables' owner to show FORCE holds it. */
export const OWNER_ROLE = "keel_elpg_owner";
/** The transaction setting the RLS policies compare each row's scope with. */
export const SETTING = "app.scope";

/** The log the contracts run on, with row-level security. */
export const NAMES: PgLogNames = {
  schema: "elog",
  entries: "log_entries",
  heads: "log_heads",
  producers: "log_producers",
  channel: "elog_wake",
};

/** The same tables without row-level security. */
export const PLAIN_NAMES: PgLogNames = {
  ...NAMES,
  schema: "elog_plain",
  channel: "elog_plain_wake",
};

/** The fixture migration that the CI gate lints with Squawk (test/fixtures/log-migration.sql). */
export const FIXTURE_MIGRATION: Migration = logMigration(NAMES, {
  id: "0001_event_log",
  rls: { setting: SETTING, roles: [APP_ROLE] },
});

export const MIGRATIONS: readonly Migration[] = [
  FIXTURE_MIGRATION,
  logMigration(PLAIN_NAMES, { id: "0002_event_log_plain" }),
];

/** The app's RLS transaction: the scope as a transaction setting, reads in one read-only snapshot. */
export function scopedBy(pool: Pool): PgLogStoreOptions<TypedBody>["runInScope"] {
  return (scope, mode, fn) =>
    withSettings(pool, { [SETTING]: scope }, fn, mode === "read" ? { snapshot: true } : undefined);
}

/** Removes every row of a log, so each case starts from empty tables. */
export async function truncate(
  q: { query(text: string): Promise<unknown> },
  n: PgLogNames = NAMES,
): Promise<void> {
  await q.query(
    `truncate ${n.schema}.${n.heads}, ${n.schema}.${n.entries}, ${n.schema}.${n.producers}`,
  );
}

/** Resolves once `ready()` holds, re-checked whenever `poke()` is called. */
export function signal(): { poke(): void; until(ready: () => boolean): Promise<void> } {
  const waiters = new Set<() => void>();
  return {
    poke() {
      for (const w of Array.from(waiters)) w();
    },
    until(ready) {
      if (ready()) return Promise.resolve();
      return new Promise((resolve) => {
        const probe = (): void => {
          if (!ready()) return;
          waiters.delete(probe);
          resolve();
        };
        waiters.add(probe);
      });
    },
  };
}
