// A worker's database: one clone of the template per Vitest pool slot, created the first time the slot asks
// and reset by every later file that runs in it.
import { systemClock } from "@keel-kit/base";
import { createPool } from "@keel-kit/pg-kit";
import { InvariantError } from "@keel-kit/result";
import type { Pool } from "pg";
import { cloneName } from "./names.ts";
import { type ResetSchemas, resetDatabase } from "./reset.ts";
import { createDatabase, databaseUrl, urlWithUser, withClient } from "./server.ts";
import { type HarnessContext, PROVIDE_KEY } from "./setup.ts";

export interface TestDatabase {
  /** The clone, as the harness's admin role. */
  url: string;
  /** The clone as a login role the harness created; another role is a bug. */
  urlAs(role: string): string;
  /** A pool on the clone (pg-kit's createPool), as `role` when given; close() ends it. */
  pool(o?: { role?: string; max?: number; searchPath?: readonly string[] }): Pool;
  /** Ends every pool handed out. The clone stays for the next file in the slot. */
  close(): Promise<void>;
}

export type ResetOption = { schemas: ResetSchemas; reseed: boolean } | "none";

async function harnessContext(): Promise<HarnessContext> {
  // Loaded here, inside a worker: the root of this package is also imported by the setup process.
  const { inject } = await import("vitest");
  const ctx = inject(PROVIDE_KEY) as HarnessContext | undefined;
  if (ctx === undefined) {
    throw new InvariantError(
      "no test database was provided: run this file in a Vitest project whose globalSetup is createGlobalSetup",
    );
  }
  return ctx;
}

/**
 * This pool slot's clone of the template (VITEST_POOL_ID), with a pool factory over it. The first call in
 * a slot clones the template; every later call resets the clone as `reset` says, so a file starts from
 * the template's state whatever ran before it. The reset happens on the call, not per test: in beforeAll
 * the tests of a file share one state and see each other's writes; in beforeEach (with close() in
 * afterEach) every test starts from the template.
 */
export async function testDatabase(o: { reset: ResetOption }): Promise<TestDatabase> {
  const ctx = await harnessContext();
  const slot = process.env["VITEST_POOL_ID"] ?? "1";
  const name = cloneName(ctx.prefix, ctx.salt, slot);
  const url = databaseUrl(ctx.adminUrl, name);
  const created = await withClient(ctx.adminUrl, async (admin) => {
    const { rows } = await admin.query("select 1 from pg_database where datname = $1", [name]);
    if (rows.length > 0) return false;
    await createDatabase(admin, name, { template: ctx.template, clock: systemClock() });
    return true;
  });
  if (!created && o.reset !== "none") {
    const reset = o.reset;
    await withClient(url, (c) => resetDatabase(c, { ...reset, seeds: ctx.seeds }));
  }
  const passwords = new Map(ctx.roles.map((r) => [r.name, r.password]));
  const urlAs = (role: string): string => {
    const password = passwords.get(role);
    if (password === undefined) {
      throw new InvariantError("urlAs names a login role that the harness options list");
    }
    return urlWithUser(url, role, password);
  };
  const pools: Pool[] = [];
  return {
    url,
    urlAs,
    pool(p = {}) {
      const pool = createPool({
        url: p.role === undefined ? url : urlAs(p.role),
        applicationName: `${ctx.prefix}-test`,
        max: p.max ?? ctx.poolMax,
        ...(p.searchPath === undefined ? {} : { searchPath: p.searchPath }),
      });
      pools.push(pool);
      return pool;
    },
    async close() {
      const open = pools.splice(0);
      await Promise.all(open.map((p) => (p.ending ? Promise.resolve() : p.end())));
    },
  };
}
