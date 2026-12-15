import { scryptSync } from "node:crypto";
import { memoryRateLimiter } from "@keel-kit/base";
import { fakeClock } from "@keel-kit/base/testing/clock";
import { seededRandom } from "@keel-kit/base/testing/random";
import { vitestApi } from "@keel-kit/contract-kit/vitest";
import { Secret } from "@keel-kit/env";
import { invariant } from "@keel-kit/result";
import { expect, it, vi } from "vitest";
import { type AuthCrypto, armDevBypass, createAuth, sessionCookieSpec } from "../src/index.ts";
import { nodeAuthCrypto, scryptLegacy } from "../src/node.ts";
import { fakeAuthCrypto } from "../src/testing/auth-crypto.ts";
import { memoryAuthStores } from "../src/testing/auth-stores.ts";
import { describeAuthCryptoConformance } from "../src/testing.ts";

const cookie = sessionCookieSpec({
  baseName: "test",
  scope: { kind: "host" },
  alsoClear: [{ kind: "domain", domain: "example.org" }],
});
const password = new Secret("test credential");
const input = { identifier: "member", role: "member", password };
const login = { ...input, rateKey: "key", carrier: "cookie" } as const;
function fixture(crypto: AuthCrypto = fakeAuthCrypto(), recovery = false) {
  const stores = memoryAuthStores(),
    clock = fakeClock();
  const auth = createAuth({
    clock,
    crypto,
    stores,
    random: seededRandom(5),
    limiter: memoryRateLimiter({ clock, maxKeys: 100, whenFull: "deny" }),
    roles: ["member"],
    credentialPolicy: { passwordAfterPasskey: "refuse", recovery },
    sessions: {
      default: { idleTtlMs: 1000, absoluteTtlMs: 2000, touchThrottleMs: 10 },
      bearerPrefix: "test_",
    },
    http: { cookie, bearerOnlyHosts: ["native.example.org"] },
  });
  return { stores, auth, crypto };
}
it("bootstraps once, refunds successful logins, retires passwords and rotates the epoch", async () => {
  const { auth, crypto } = fixture();
  const hash = vi.spyOn(crypto, "hashPassword");
  const created = await auth.accounts.ensure(input);
  invariant(created.ok, "bootstrap");
  const id = created.value.accountId;
  await auth.accounts.ensure(input);
  expect(hash).toHaveBeenCalledTimes(1);
  for (let i = 0; i < 6; i++) expect((await auth.loginWithPassword(login)).ok).toBe(true);
  await auth.accounts.setPasskeyCount(id, 1);
  expect(await auth.loginWithPassword(login)).toMatchObject({
    error: { kind: "password_disabled" },
  });
  await auth.accounts.setPasskeyCount(id, 0);
  const signed = await auth.loginWithPassword(login);
  invariant(signed.ok, "password restored");
  await auth.accounts.ensure({ ...input, password: new Secret("replacement") });
  expect((await auth.validate(signed.value.token)).ok).toBe(false);
  expect(await auth.listSessions(id)).toEqual([]);
});
it("verifies unknown users against a dummy and limits the source/identifier pair", async () => {
  const { auth, crypto } = fixture();
  const verify = vi.spyOn(crypto, "verifyPassword");
  for (let i = 0; i < 5; i++)
    expect(await auth.loginWithPassword(login)).toMatchObject({
      error: { kind: "invalid_credentials" },
    });
  expect(await auth.loginWithPassword(login)).toMatchObject({ error: { kind: "rate_limited" } });
  expect(verify).toHaveBeenCalledTimes(5);
});
it("rejects ambiguous carriers, ignores ambient cookies on bearer-only hosts and clears both scopes", async () => {
  const { auth } = fixture();
  const created = await auth.accounts.create(input);
  invariant(created.ok, "account");
  const bearer = await auth.mintSession(created.value.accountId, {
    method: "device",
    carrier: "bearer",
  });
  const headers = { cookie: "__Host-test=ambient", authorization: "Bearer " + bearer.token };
  const native = new Request("https://native.example.org", { headers });
  expect(auth.ambientCredential(native)).toBe(false);
  expect((await auth.authenticate(native)).ok).toBe(true);
  expect(await auth.authenticate(new Request("https://example.org", { headers }))).toMatchObject({
    error: { kind: "ambiguous_auth" },
  });
  expect(cookie.clear()).toEqual([
    "__Host-test=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax; Secure",
    "test=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax; Secure; Domain=example.org",
  ]);
});
it("arms bypass only on local development binds with loopback cookies and no public origin", () => {
  const safe = {
    accountId: "account",
    bindHost: "127.0.0.1",
    mode: "development",
    cookie: sessionCookieSpec({ baseName: "test", scope: { kind: "loopback" } }),
  } as const;
  expect(armDevBypass(safe).ok).toBe(true);
  for (const unsafe of [
    { mode: "production" },
    { bindHost: "0.0.0.0" },
    { publicOrigin: "https://example.org" },
    { cookie },
  ] as const)
    expect(armDevBypass({ ...safe, ...unsafe }).ok).toBe(false);
});
const [major = 0, minor = 0] = process.versions.node.split(".").map(Number);
if (major > 24 || (major === 24 && minor >= 7)) {
  describeAuthCryptoConformance(() => nodeAuthCrypto(), vitestApi);
  it("upgrades scrypt at login, bounds PHC work and hashes tokens as SHA-256", async () => {
    const { auth, stores, crypto } = fixture(nodeAuthCrypto({ legacy: [scryptLegacy] }));
    const salt = Buffer.alloc(16, 7);
    const key = scryptSync(password.reveal(), salt, 64);
    await auth.accounts.create(input);
    const row = await stores.accounts.find(input.identifier);
    invariant(row, "account");
    const legacy = "scrypt$" + salt.toString("hex") + "$" + key.toString("hex");
    await stores.accounts.put(
      { ...row, revision: "legacy", value: { ...row.value, password: legacy } },
      row.revision,
    );
    expect((await auth.loginWithPassword(login)).ok).toBe(true);
    const phc = (await stores.accounts.get(row.id))?.value.password;
    invariant(phc, "password");
    expect(phc).toContain("$argon2id$v=19$m=19456,t=2,p=1$");
    expect((await crypto.verifyPassword(password, phc.replace("19456", "99999"))).ok).toBe(false);
    expect(crypto.hashToken("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });
} else {
  it("refuses the native adapter below the Argon2id floor", () => {
    expect(() => nodeAuthCrypto()).toThrow("24.7");
  });
}
it.each([true, false])(
  "retirement respects recovery=%s and never revives a revoked grant",
  async (recovery) => {
    const { auth } = fixture(fakeAuthCrypto(), recovery);
    await auth.accounts.create(input);
    const r = await auth.loginWithPassword(login);
    invariant(r.ok, "password login");
    const { session, token } = r.value;
    await auth.accounts.setPasskeyCount(session.accountId, 1);
    expect((await auth.validate(token)).ok).toBe(recovery);
    await auth.accounts.setPasskeyCount(session.accountId, 0);
    expect((await auth.validate(token)).ok).toBe(recovery);
  },
);
