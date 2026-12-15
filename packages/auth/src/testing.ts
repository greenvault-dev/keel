import { memoryRateLimiter } from "@keel-kit/base";
import { fakeClock } from "@keel-kit/base/testing/clock";
import { seededRandom } from "@keel-kit/base/testing/random";
import {
  type Contract,
  defineContract,
  type RunOptions,
  runContract,
  type TestApi,
} from "@keel-kit/contract-kit";
import { Secret } from "@keel-kit/env";
import { invariant } from "@keel-kit/result";
import {
  type AuthCrypto,
  type AuthStores,
  createAuth,
  type HandoffStore,
  sessionCookieSpec,
} from "./index.ts";
import { fakeAuthCrypto } from "./testing/auth-crypto.ts";

async function setup(stores: AuthStores) {
  const clock = fakeClock();
  const crypto = fakeAuthCrypto();
  const auth = createAuth({
    clock,
    crypto,
    random: seededRandom(7),
    stores,
    roles: ["member"],
    limiter: memoryRateLimiter({ clock, maxKeys: 100, whenFull: "deny" }),
    sessions: {
      default: { idleTtlMs: 100, absoluteTtlMs: 180, touchThrottleMs: 30 },
      byMethod: { device: { idleTtlMs: null, absoluteTtlMs: null, touchThrottleMs: 30 } },
    },
    credentialPolicy: { passwordAfterPasskey: "refuse", recovery: false },
    magicLinks: { signup: "off", ttlMs: 100, maxLivePerIdentifier: 1 },
    http: { cookie: sessionCookieSpec({ baseName: "session", scope: { kind: "host" } }) },
  });
  const created = await auth.accounts.create({ role: "member", identifier: "member" });
  invariant(created.ok, "could not create fixture");
  const id = created.value.accountId;
  const grant = await auth.mintSession(id, { method: "password", carrier: "cookie" });
  return { clock, crypto, auth, id, ...grant };
}
export const authStoresContract: Contract<AuthStores> = defineContract<AuthStores>("auth stores", [
  {
    name: "hashed credentials, throttled touch, sliding idle and absolute limit",
    async run(stores, ctx) {
      const { clock, token, auth, crypto, session, id } = await setup(stores);
      const device = await auth.mintSession(id, { method: "device", carrier: "bearer" });
      const row = () => stores.sessions.get(session.sessionId);
      ctx.equal((await row())?.lookup, crypto.hashToken(token));
      ctx.equal(JSON.stringify(await row()).includes(token), false);
      const start = clock.now();
      const expiry = async () =>
        (await auth.listSessions(id)).find((r) => r.sessionId === session.sessionId)?.expiresAt;
      ctx.equal(await expiry(), start + 100);
      await clock.advance(10);
      await auth.validate(token);
      ctx.equal((await row())?.value.lastUsedAt, start);
      await clock.advance(80);
      await auth.validate(token);
      ctx.equal((await row())?.value.lastUsedAt, start + 90);
      ctx.equal(await expiry(), start + 180);
      await clock.advance(80);
      ctx.equal((await auth.validate(token)).ok, true);
      await clock.advance(10);
      ctx.equal((await auth.validate(token)).ok, false);
      ctx.equal((await auth.validate(device.token)).ok, true);
    },
  },
  {
    name: "touch false leaves the idle deadline intact",
    async run(stores, ctx) {
      const { auth, clock, token } = await setup(stores);
      await clock.advance(90);
      await auth.validate(token, { touch: false });
      await clock.advance(10);
      ctx.equal((await auth.validate(token)).ok, false);
    },
  },
  {
    name: "audience, ownership, except, parent revocation and account disable",
    async run(stores, ctx) {
      const { auth, session, token, id, clock } = await setup(stores);
      const brief = await auth.capabilities.mint(session, { audience: "read", ttlMs: 1 });
      await clock.advance(1);
      ctx.equal((await auth.validate(brief, { audience: "read" })).ok, false);
      const child = () => auth.capabilities.mint(session, { audience: "read" });
      const first = await child();
      const wrong = await auth.validate(first);
      ctx.equal(!wrong.ok && wrong.error.kind, "wrong_audience");
      ctx.equal((await auth.validate(first, { audience: "read" })).ok, true);
      ctx.equal(await auth.revoke("foreign", session.sessionId), false);
      await auth.revokeAll(id, { except: session.sessionId });
      ctx.equal((await auth.validate(token)).ok, true);
      ctx.equal((await auth.validate(first, { audience: "read" })).ok, false);
      const second = await child();
      await auth.revoke(id, session.sessionId);
      ctx.equal((await auth.validate(second, { audience: "read" })).ok, false);
      const next = await auth.mintSession(id, { method: "device", carrier: "bearer" });
      await auth.accounts.disable(id);
      ctx.equal((await auth.validate(next.token)).ok, false);
    },
  },
  {
    name: "loopback redemption has one winner",
    async run(stores, ctx) {
      const { auth, id } = await setup(stores);
      const link = await auth.loopbackLinks.issue(id);
      const race = await Promise.all([
        auth.loopbackLinks.redeem(link, "cookie"),
        auth.loopbackLinks.redeem(link, "cookie"),
      ]);
      ctx.equal(race.filter((result) => result.ok).length, 1);
    },
  },
  {
    name: "bounded reusable magic links with hashed one-time handoff and decoy",
    async run(stores, ctx) {
      const { auth, clock } = await setup(stores);
      ctx.equal((await auth.magicLinks.issue("unknown")).delivery, null);
      ctx.equal(await stores.links.list(), []);
      const tickets = await Promise.all([
        auth.magicLinks.issue("member"),
        auth.magicLinks.issue("member"),
      ]);
      ctx.equal(tickets.filter((t) => t.delivery !== null).length, 1);
      const issued = tickets.find((t) => t.delivery !== null);
      invariant(issued?.delivery, "no delivery");
      const token = issued.delivery.reveal();
      const rows = JSON.stringify(await stores.links.list());
      ctx.equal(rows.includes(issued.ticket) || rows.includes(token), false);
      ctx.equal(await auth.magicLinks.poll(issued.ticket), null);
      for (let i = 0; i < 2; i++)
        ctx.equal((await auth.magicLinks.redeem(token, "cookie")).ok, true);
      ctx.equal(Boolean(await auth.magicLinks.poll(issued.ticket)), true);
      ctx.equal(await auth.magicLinks.poll(issued.ticket), null);
      await clock.advance(100);
      ctx.equal((await auth.magicLinks.redeem(token, "cookie")).ok, false);
      ctx.equal(Boolean((await auth.magicLinks.issue("member")).delivery), true);
    },
  },
]);
export const handoffStoreContract: Contract<HandoffStore> = defineContract<HandoffStore>(
  "handoff store (capacity one)",
  [
    {
      name: "unknown approvals do nothing, capacity is bounded, expiry and take are atomic",
      async run(store, ctx) {
        const approval = { accountId: "account", epoch: "version", audience: null };
        await store.approve("unknown", approval, 1);
        ctx.equal(await store.take("unknown", 1), null);
        ctx.equal(await store.reserve("hash", 5, 1), true);
        ctx.equal(await store.reserve("other", 6, 2), false);
        await store.approve("hash", approval, 3);
        ctx.equal(await store.take("hash", 5), null);
        ctx.equal(await store.reserve("other", 8, 5), true);
        await store.approve("other", approval, 6);
        const results = await Promise.all([store.take("other", 6), store.take("other", 6)]);
        ctx.equal(results.filter(Boolean), [approval]);
      },
    },
  ],
);
export const authCryptoContract: Contract<AuthCrypto> = defineContract<AuthCrypto>("auth crypto", [
  {
    name: "stable opaque token digests and password verification",
    async run(crypto, ctx) {
      const secret = new Secret("test credential");
      const digest = crypto.hashToken(secret.reveal());
      ctx.equal(digest === secret.reveal(), false);
      ctx.equal(crypto.hashToken(secret.reveal()), digest);
      ctx.equal(crypto.hashToken("other") === digest, false);
      const phc = await crypto.hashPassword(secret);
      ctx.equal(await crypto.verifyPassword(secret, phc), { ok: true, needsRehash: false });
      ctx.equal((await crypto.verifyPassword(new Secret("other"), phc)).ok, false);
    },
  },
]);
export function describeAuthStoresConformance(
  make: () => AuthStores | Promise<AuthStores>,
  api: TestApi,
  options?: RunOptions,
): void {
  runContract(authStoresContract, make, api, options);
}
export function describeHandoffStoreConformance(
  make: () => HandoffStore | Promise<HandoffStore>,
  api: TestApi,
  options?: RunOptions,
): void {
  runContract(handoffStoreContract, make, api, options);
}
export function describeAuthCryptoConformance(
  make: () => AuthCrypto | Promise<AuthCrypto>,
  api: TestApi,
  options?: RunOptions,
): void {
  runContract(authCryptoContract, make, api, options);
}
