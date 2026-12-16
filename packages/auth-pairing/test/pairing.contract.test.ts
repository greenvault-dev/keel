import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createAuth, sessionCookieSpec } from "@keel-kit/auth";
import { authSqliteMigrations, sqliteAuthStores } from "@keel-kit/auth/stores/sqlite";
import { fakeAuthCrypto } from "@keel-kit/auth/testing/auth-crypto";
import { memoryAuthStores } from "@keel-kit/auth/testing/auth-stores";
import { memoryRateLimiter, randomToken, systemClock, systemRandom } from "@keel-kit/base";
import { vitestApi } from "@keel-kit/contract-kit/vitest";
import { Secret } from "@keel-kit/env";
import { invariant } from "@keel-kit/result";
import { migrate } from "@keel-kit/sqlite-kit";
import { afterEach, expect, it } from "vitest";
import { hashPairingCode, newPairingCode } from "../src/device.ts";
import { createPairing } from "../src/index.ts";
import { pairingSqliteMigrations, sqlitePairingStores } from "../src/stores/sqlite.ts";
import { fakeChannel } from "../src/testing/pairing-channel.ts";
import { memoryPairingStores } from "../src/testing/pairing-stores.ts";
import {
  describePairingChannelConformance,
  describePairingStoresConformance,
} from "../src/testing.ts";

let db: DatabaseSync | undefined;
afterEach(() => {
  db?.close();
  db = undefined;
});
function open(path: string) {
  db?.close();
  db = new DatabaseSync(path);
  invariant(
    migrate(db, [...authSqliteMigrations, ...pairingSqliteMigrations]).ok,
    "migration failed",
  );
  return { stores: sqlitePairingStores(db), accounts: sqliteAuthStores(db) };
}
describePairingStoresConformance(memoryPairingStores, vitestApi, { label: "memory" });
describePairingStoresConformance(() => open(":memory:").stores, vitestApi, { label: "SQLite" });
describePairingChannelConformance(fakeChannel, vitestApi);
it.each(["memory", "sqlite"])(
  "%s retains only hashes, burns attempts, reconnects and replaces once",
  async (backend) => {
    const path = join(mkdtempSync(join(tmpdir(), "pairing-")), "data.db");
    const memory = { stores: memoryPairingStores(), accounts: memoryAuthStores() };
    const crypto = fakeAuthCrypto(),
      clock = systemClock(),
      random = systemRandom;
    const policy = { idleTtlMs: null, absoluteTtlMs: null, touchThrottleMs: 0 };
    const limiter = memoryRateLimiter({ clock, maxKeys: 100, whenFull: "deny" });
    const notices: unknown[] = [];
    function start() {
      const { stores, accounts } = backend === "memory" ? memory : open(path);
      const auth = createAuth({
        clock,
        random,
        limiter,
        crypto,
        roles: ["member"],
        stores: accounts,
        credentialPolicy: { passwordAfterPasskey: "allow", recovery: false },
        sessions: { default: policy, byMethod: { device: policy }, bearerPrefix: "test_" },
        http: { cookie: sessionCookieSpec({ baseName: "test", scope: { kind: "host" } }) },
      });
      const pairing = createPairing(auth, {
        clock,
        random,
        stores,
        limiter,
        maxAttempts: 2,
        maxParked: 1,
        async notify(p) {
          notices.push(p);
        },
      });
      return { auth, pairing, stores };
    }
    let { auth, pairing, stores } = start();
    const account = await auth.accounts.create({ identifier: "member", role: "member" });
    invariant(account.ok, "account");
    const { accountId } = account.value;
    const { session } = await auth.mintSession(accountId, {
      method: "password",
      carrier: "cookie",
    });
    async function park() {
      const channel = fakeChannel(),
        code = newPairingCode(random);
      const result = await pairing.request({
        deviceId: "device",
        label: "label",
        rateKey: "local",
        channel,
        codeHash: await hashPairingCode(code),
      });
      invariant(result.ok, "request");
      return { channel, code, id: result.value.requestId };
    }
    const first = await park();
    expect(notices).toEqual([{ requestId: first.id, label: "label" }]);
    expect((await stores.requests.find(first.id))?.codeHash).toBe(
      await hashPairingCode(first.code),
    );
    await expect(park()).rejects.toThrow("request");
    await pairing.approve(session, first.id, first.code, "");
    expect((await stores.requests.find(first.id))?.attempts).toBe(0);
    for (let i = 0; i < 2; i++) await pairing.approve(session, first.id, "wrong", "name");
    expect(first.channel.reason).toBe("declined");
    const dropped = await park();
    await pairing.dropChannel(dropped.id);
    expect(await pairing.approve(session, dropped.id, dropped.code, "name")).toMatchObject({
      error: { kind: "gone" },
    });
    const broken = await park();
    broken.channel.send = () => {
      throw new Error("transport closed");
    };
    expect(await pairing.approve(session, broken.id, broken.code, "name")).toMatchObject({
      error: { kind: "gone" },
    });
    expect((await auth.listSessions(accountId)).filter((s) => s.method === "device")).toEqual([]);
    const active = await park();
    expect(
      await pairing.approve({ ...session, accountId }, active.id, active.code, "name"),
    ).toMatchObject({ value: { replaces: "revoked" } });
    const token = active.channel.token;
    invariant(token, "token");
    const orphan = await park();
    pairing.close();
    ({ auth, pairing, stores } = start());
    expect(await pairing.pending(accountId)).toHaveLength(1);
    expect(await pairing.approve(session, orphan.id, orphan.code, "name")).toMatchObject({
      error: { kind: "gone" },
    });
    expect(await auth.validate(token, { touch: false })).toMatchObject({
      value: { method: "device", carrier: "bearer" },
    });
    const next = await park();
    expect(
      await pairing.approve({ ...session, accountId: "other" }, next.id, next.code, "name"),
    ).toMatchObject({ error: { kind: "owned_elsewhere" } });
    const approvals = await Promise.all(
      [1, 2].map(() => pairing.approve(session, next.id, next.code, "name")),
    );
    expect(approvals.filter((a) => a.ok)).toEqual([
      { ok: true, value: { deviceId: "device", replaces: "active" } },
    ]);
    expect((await auth.validate(token)).ok).toBe(false);
    invariant(next.channel.token, "replacement");
    expect(await pairing.revokeDevice(session, "device")).toBe(true);
    expect((await auth.validate(next.channel.token)).ok).toBe(false);
    const configured = {
      accountId,
      deviceId: "device",
      name: "server",
      token: new Secret(randomToken(random)),
    };
    await pairing.ensureConfigured(configured);
    await pairing.ensureConfigured(configured);
    expect((await auth.validateImportedBearer(configured.token)).ok).toBe(true);
    pairing.close();
  },
);
