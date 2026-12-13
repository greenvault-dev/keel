// The globalSetup of this package's database project: the fixture logs through pg-kit's runner, on the
// server KEEL_PG_TEST_URL names, else on a container from pg-test's pinned image.
import { systemClock } from "@keel-kit/base";
import { lockKeyFor } from "@keel-kit/pg-kit";
import { ledgerApplier, runMigrations } from "@keel-kit/pg-kit/migrate";
import { createGlobalSetup, PG_TEST_URL_ENV, POSTGRES_TEST_IMAGE } from "@keel-kit/pg-test";
import type { TestProject } from "vitest/node";
import { APP_ROLE, MIGRATIONS, NAMES, OWNER_ROLE, PLAIN_NAMES } from "./support.ts";

const url = process.env[PG_TEST_URL_ENV];

export const setup: (project: TestProject) => Promise<() => Promise<void>> = createGlobalSetup({
  prefix: "keel_elpg",
  provision: {
    ...(url === undefined || url === "" ? {} : { url }),
    container: { image: POSTGRES_TEST_IMAGE, label: "keel-pg-test" },
  },
  allowRemote: false,
  roles: [
    { name: APP_ROLE, login: true },
    { name: OWNER_ROLE, login: false },
  ],
  grants: [
    { role: APP_ROLE, schema: NAMES.schema, tables: "rw" },
    { role: APP_ROLE, schema: PLAIN_NAMES.schema, tables: "rw" },
  ],
  async migrate(templateUrl) {
    const result = await runMigrations({
      connection: { directUrl: templateUrl },
      lockKey: lockKeyFor("keel-elpg-fixture"),
      appliers: [ledgerApplier({ migrations: MIGRATIONS, ledger: "public.elog_ledger" })],
      lockWaitMs: 5000,
      lockTimeout: "5s",
      statementTimeout: "30s",
      clock: systemClock(),
    });
    if (result.status !== "applied" && result.status !== "current") {
      throw new Error(`fixture migrations ended ${result.status}`);
    }
  },
  fingerprint: [new URL("../src/", import.meta.url), new URL("./support.ts", import.meta.url)],
  staleAfterMs: 6 * 60 * 60 * 1000,
  maxConnectionsBudget: { workers: 8, poolMax: 4 },
});
