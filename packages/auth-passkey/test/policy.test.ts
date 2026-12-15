import { type AuthCrypto, createAuth, sessionCookieSpec } from "@keel-kit/auth";
import { fakeAuthCrypto } from "@keel-kit/auth/testing/auth-crypto";
import { memoryAuthStores } from "@keel-kit/auth/testing/auth-stores";
import { memoryRateLimiter } from "@keel-kit/base";
import { fakeClock } from "@keel-kit/base/testing/clock";
import { seededRandom } from "@keel-kit/base/testing/random";
import { Secret } from "@keel-kit/env";
import { invariant } from "@keel-kit/result";
import { expect, it } from "vitest";

const cookie = sessionCookieSpec({
  baseName: "test",
  scope: { kind: "host" },
  alsoClear: [{ kind: "domain", domain: "example.org" }],
});
const password = new Secret("test credential");
const input = { identifier: "member", role: "member", password };
const login = { ...input, rateKey: "key", carrier: "cookie" } as const;
function fixture(crypto: AuthCrypto = fakeAuthCrypto()) {
  const stores = memoryAuthStores(),
    clock = fakeClock();
  const auth = createAuth({
    clock,
    crypto,
    stores,
    random: seededRandom(5),
    limiter: memoryRateLimiter({ clock, maxKeys: 100, whenFull: "deny" }),
    roles: ["member"],
    credentialPolicy: { passwordAfterPasskey: "refuse", recovery: false },
    sessions: {
      default: { idleTtlMs: 1000, absoluteTtlMs: 2000, touchThrottleMs: 10 },
      bearerPrefix: "test_",
    },
    http: { cookie, bearerOnlyHosts: ["native.example.org"] },
  });
  return { stores, auth, crypto, clock };
}

import { createPasskeys, memoryChallengeStore } from "../src/index.ts";
import { memoryPasskeyStore } from "../src/testing/passkey-store.ts";
import { fakeWebAuthn } from "../src/testing/webauthn.ts";

it("binds registration to a session, retires passwords and restores them on removal", async () => {
  const { auth, clock } = fixture();
  await auth.accounts.create(input);
  const initial = await auth.loginWithPassword(login);
  invariant(initial.ok, "password");
  const { session: s, token } = initial.value;
  const keys = createPasskeys(auth, memoryPasskeyStore(), {
    clock,
    random: seededRandom(13),
    rpId: "example.org",
    origins: ["https://example.org"],
    rpName: "Test",
    webauthn: fakeWebAuthn(),
  });
  const start = await keys.startRegistration(s);
  invariant(start.ok, "registration");
  const { challengeId, options } = start.value;
  const credential = {
    type: "public-key",
    id: "credential",
    rawId: "credential",
    clientExtensionResults: {},
  } as const;
  const finish = () =>
    keys.finishRegistration(s, challengeId, {
      ...credential,
      response: { clientDataJSON: options.challenge, attestationObject: "data" },
    });
  const added = await finish();
  invariant(added.ok, "enroll");
  expect((await finish()).ok).toBe(false);
  expect((await auth.validate(token)).ok).toBe(false);
  expect((await keys.startRegistration(s)).ok).toBe(false);
  const next = await keys.startLogin();
  const signed = await keys.finishLogin({
    rateKey: "key",
    challengeId: next.challengeId,
    carrier: "cookie",
    response: {
      ...credential,
      response: {
        authenticatorData: "data",
        signature: "proof",
        clientDataJSON: next.options.challenge,
        userHandle: options.user.id,
      },
    },
  });
  invariant(signed.ok, "login");
  expect((await keys.revoke(signed.value.session, added.value.passkeyId)).ok).toBe(true);
  expect((await auth.loginWithPassword(login)).ok).toBe(true);
});
it("caps each kind independently and expires at the deadline", async () => {
  const clock = fakeClock();
  const s = memoryChallengeStore({ maxPendingPerKind: 1, clock });
  const challenge = { challenge: "c", expiresAt: clock.now() + 10 };
  await s.put("registration", "r", challenge);
  for (const id of ["a", "b"]) await s.put("login", id, challenge);
  expect(await s.take("login", "a")).toBeNull();
  expect(await s.take("registration", "r")).toEqual(challenge);
  await clock.advance(10);
  expect(await s.take("login", "b")).toBeNull();
});
