import { DatabaseSync } from "node:sqlite";
import { fakeClock } from "@keel-kit/base/testing/clock";
import { vitestApi } from "@keel-kit/contract-kit/vitest";
import { afterAll } from "vitest";
import { memoryChallengeStore } from "../src/index.ts";
import { simpleWebAuthnLib } from "../src/server.ts";
import { passkeySqliteMigrations, sqlitePasskeyStore } from "../src/stores/sqlite.ts";
import { memoryPasskeyStore } from "../src/testing/passkey-store.ts";
import { fakeWebAuthn } from "../src/testing/webauthn.ts";
import {
  describeChallengeStoreConformance,
  describePasskeyStoreConformance,
  describeWebauthnConformance,
} from "../src/testing.ts";

const db = new DatabaseSync(":memory:");
for (const m of passkeySqliteMigrations) {
  if (typeof m.up === "string") db.exec(m.up);
  else m.up(db);
}
afterAll(() => db.close());
describePasskeyStoreConformance(memoryPasskeyStore, vitestApi, { label: "memory" });
describePasskeyStoreConformance(() => sqlitePasskeyStore(db), vitestApi, { label: "sqlite" });
describeChallengeStoreConformance(
  () => memoryChallengeStore({ maxPendingPerKind: 1, clock: fakeClock() }),
  vitestApi,
);
describeWebauthnConformance(fakeWebAuthn, vitestApi, { label: "fake" });
describeWebauthnConformance(() => simpleWebAuthnLib, vitestApi, { label: "server" });
