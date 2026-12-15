import { vitestApi } from "@keel-kit/contract-kit/vitest";
import { type TestDatabase, testDatabase } from "@keel-kit/pg-test";
import { afterAll, beforeAll } from "vitest";
import { AUTH_TABLES, pgAuthStores } from "../src/pg.ts";
import { describeAuthStoresConformance } from "../src/testing.ts";

let db: TestDatabase;
let pool: ReturnType<TestDatabase["pool"]>;
beforeAll(async () => {
  db = await testDatabase({ reset: "none" });
  pool = db.pool({ max: 4 });
});
afterAll(async () => {
  await db.close();
});
describeAuthStoresConformance(
  async () => {
    await pool.query("TRUNCATE " + Object.values(AUTH_TABLES).join(","));
    return pgAuthStores(pool, { run: (fn) => fn(pool) });
  },
  vitestApi,
  { label: "Postgres" },
);
