import { systemClock } from "@keel-kit/base";
import { lockKeyFor } from "@keel-kit/pg-kit";
import { ledgerApplier, runMigrations } from "@keel-kit/pg-kit/migrate";
import { createGlobalSetup, PG_TEST_URL_ENV, POSTGRES_TEST_IMAGE } from "@keel-kit/pg-test";
import type { TestProject } from "vitest/node";
import { passkeyPgMigrations } from "../src/pg.ts";

const url = process.env[PG_TEST_URL_ENV];

export const setup: (project: TestProject) => Promise<() => Promise<void>> = createGlobalSetup({
  prefix: "keel_passkey",
  provision: {
    ...(url === undefined || url === "" ? {} : { url }),
    container: { image: POSTGRES_TEST_IMAGE, label: "keel-pg-test" },
  },
  allowRemote: false,
  async migrate(templateUrl) {
    const result = await runMigrations({
      connection: { directUrl: templateUrl },
      lockKey: lockKeyFor("keel-passkey-fixture"),
      appliers: [
        ledgerApplier({ migrations: passkeyPgMigrations(), ledger: "public.passkey_ledger" }),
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
  fingerprint: [new URL("../src/", import.meta.url)],
  staleAfterMs: 6 * 60 * 60 * 1000,
  maxConnectionsBudget: { workers: 8, poolMax: 4 },
});
