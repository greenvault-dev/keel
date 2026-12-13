// The globalSetup of this package's database project: the fixture migrations through pg-kit's runner, on
// the server KEEL_PG_TEST_URL names, else on a container from the pinned image.
import { systemClock } from "@keel-kit/base";
import { lockKeyFor } from "@keel-kit/pg-kit";
import { ledgerApplier, runMigrations, sqlDir } from "@keel-kit/pg-kit/migrate";
import type { TestProject } from "vitest/node";
import { createGlobalSetup, PG_TEST_URL_ENV, POSTGRES_TEST_IMAGE } from "../src/index.ts";

const MIGRATIONS = new URL("./fixtures/migrations/", import.meta.url);

/** Login and owner roles of the fixture app; the suite's role cases create their own. */
export const APP_ROLE = "keel_pgtest_app";

const url = process.env[PG_TEST_URL_ENV];

export const setup: (project: TestProject) => Promise<() => Promise<void>> = createGlobalSetup({
  prefix: "keel_pgtest",
  provision: {
    ...(url === undefined || url === "" ? {} : { url }),
    container: { image: POSTGRES_TEST_IMAGE, label: "keel-pg-test" },
  },
  allowRemote: false,
  roles: [{ name: APP_ROLE, login: true }],
  grants: [{ role: APP_ROLE, schema: "app", tables: "rw", sequences: true }],
  async migrate(templateUrl) {
    const result = await runMigrations({
      connection: { directUrl: templateUrl },
      lockKey: lockKeyFor("keel-pgtest-fixture"),
      appliers: [
        ledgerApplier({ migrations: sqlDir(MIGRATIONS), ledger: "public.fixture_ledger" }),
      ],
      lockWaitMs: 5000,
      lockTimeout: "5s",
      statementTimeout: "30s",
      clock: systemClock(),
    });
    if (result.status !== "applied" && result.status !== "current") {
      throw new Error(`fixture migrations ended ${result.status}`);
    }
  },
  fingerprint: [MIGRATIONS],
  staleAfterMs: 6 * 60 * 60 * 1000,
  maxConnectionsBudget: { workers: 8, poolMax: 4 },
});
