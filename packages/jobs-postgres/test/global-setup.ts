import { createGlobalSetup, PG_TEST_URL_ENV, POSTGRES_TEST_IMAGE } from "@keel-kit/pg-test";
import type { TestProject } from "vitest/node";
import { installJobs } from "../src/index.ts";

const url = process.env[PG_TEST_URL_ENV];

export const setup: (project: TestProject) => Promise<() => Promise<void>> = createGlobalSetup({
  prefix: "keel_jobs",
  provision: {
    ...(url === undefined || url === "" ? {} : { url }),
    container: { image: POSTGRES_TEST_IMAGE, label: "keel-pg-test" },
  },
  allowRemote: false,
  roles: [{ name: "jobs_runtime", login: true }],
  async migrate(ownerUrl) {
    await installJobs({ ownerUrl, schema: "outbox" });
  },
  fingerprint: [new URL("../src/", import.meta.url)],
  staleAfterMs: 6 * 60 * 60 * 1000,
  maxConnectionsBudget: { workers: 8, poolMax: 4 },
});
