import { vitestApi } from "@keel-kit/contract-kit/vitest";
import { type TestDatabase, testDatabase } from "@keel-kit/pg-test";
import { afterAll, beforeAll } from "vitest";
import { pgPairingStores } from "../src/pg.ts";
import { describePairingStoresConformance } from "../src/testing.ts";

let db: TestDatabase;
beforeAll(async () => {
  db = await testDatabase({ reset: "none" });
});
afterAll(async () => db.close());
describePairingStoresConformance(async () => {
  const pool = db.pool({ max: 2 });
  await pool.query("TRUNCATE pairing_requests,pairing_devices");
  return pgPairingStores(pool);
}, vitestApi);
