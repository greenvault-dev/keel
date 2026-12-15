import { vitestApi } from "@keel-kit/contract-kit/vitest";
import { type TestDatabase, testDatabase } from "@keel-kit/pg-test";
import { afterAll, beforeAll } from "vitest";
import { pgPasskeyStore } from "../src/pg.ts";
import { describePasskeyStoreConformance } from "../src/testing.ts";

let db: TestDatabase;
let pool: ReturnType<TestDatabase["pool"]>;
beforeAll(async () => {
  db = await testDatabase({ reset: "none" });
  pool = db.pool({ max: 4 });
});
afterAll(async () => {
  await db.close();
});
describePasskeyStoreConformance(
  async () => {
    await pool.query("TRUNCATE passkeys");
    return pgPasskeyStore(pool, { run: (fn) => fn(pool) });
  },
  vitestApi,
  { label: "Postgres" },
);
