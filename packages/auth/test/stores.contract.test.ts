import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { vitestApi } from "@keel-kit/contract-kit/vitest";
import { invariant } from "@keel-kit/result";
import { migrate } from "@keel-kit/sqlite-kit";
import { afterEach } from "vitest";
import { authSqliteMigrations, openAuthDatabase, sqliteAuthStores } from "../src/stores/sqlite.ts";
import { fakeAuthCrypto } from "../src/testing/auth-crypto.ts";
import { memoryAuthStores } from "../src/testing/auth-stores.ts";
import { memoryHandoffStore } from "../src/testing/handoff-store.ts";
import {
  describeAuthCryptoConformance,
  describeAuthStoresConformance,
  describeHandoffStoreConformance,
} from "../src/testing.ts";

describeAuthStoresConformance(memoryAuthStores, vitestApi, { label: "memory" });
describeHandoffStoreConformance(() => memoryHandoffStore(1), vitestApi);
describeAuthCryptoConformance(fakeAuthCrypto, vitestApi);
let close: (() => void) | undefined;
afterEach(() => {
  close?.();
  close = undefined;
});
describeAuthStoresConformance(
  async () => {
    const folder = mkdtempSync(join(tmpdir(), "auth-"));
    close = () => rmSync(folder, { recursive: true, force: true });
    const opened = await openAuthDatabase({
      path: join(folder, "auth.db"),
      foreignKeys: true,
      synchronous: "NORMAL",
      busyTimeoutMs: 500,
    });
    invariant(opened.ok, "open failed");
    const cleanup = close;
    close = () => {
      opened.value.close();
      cleanup();
    };
    invariant(migrate(opened.value, authSqliteMigrations).ok, "migration failed");
    return sqliteAuthStores(opened.value);
  },
  vitestApi,
  { label: "SQLite" },
);
