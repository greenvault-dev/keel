import {
  type Auth,
  type Carrier,
  type LoginFailure,
  LoginFailures,
  type Minted,
  type ValidSession,
} from "@keel-kit/auth";
import {
  type Clock,
  createKeyedLane,
  encodeBase64url,
  memoryRateLimiter,
  type Random,
  type RateLimiter,
  randomToken,
} from "@keel-kit/base";
import {
  defineFailures,
  err,
  type FailureOf,
  type Failures,
  invariant,
  ok,
  type Result,
} from "@keel-kit/result";
import type * as lib from "@simplewebauthn/server";
import type {
  AuthenticationResponseJSON,
  PublicKeyCredentialCreationOptionsJSON as CreationOptionsJSON,
  RegistrationResponseJSON,
  PublicKeyCredentialRequestOptionsJSON as RequestOptionsJSON,
} from "@simplewebauthn/server";
import { z } from "zod";

export type {
  AuthenticationResponseJSON,
  CreationOptionsJSON,
  RegistrationResponseJSON,
  RequestOptionsJSON,
};
export interface WebAuthnLib {
  generateRegistrationOptions: typeof lib.generateRegistrationOptions;
  generateAuthenticationOptions: typeof lib.generateAuthenticationOptions;
  verifyRegistrationResponse(
    o: Parameters<typeof lib.verifyRegistrationResponse>[0],
  ): Promise<{ verified: boolean; registrationInfo?: { credential: lib.WebAuthnCredential } }>;
  verifyAuthenticationResponse(
    o: Parameters<typeof lib.verifyAuthenticationResponse>[0],
  ): Promise<{ verified: boolean; authenticationInfo: { newCounter: number } }>;
}
export interface StoredPasskey {
  id: string;
  accountId: string;
  credentialId: string;
  publicKey: Uint8Array;
  counter: number;
  transports?: string[];
  label: string | null;
  createdAt: number;
  lastUsedAt: number | null;
}
export type ChallengeKind = "registration" | "login";
export interface PendingChallenge {
  challenge: string;
  expiresAt: number;
  accountId?: string;
  sessionId?: string;
}
export type NotAllowed = Extract<EnrollFailure, { kind: "not_allowed" }>;
export interface PasskeyStore {
  insert(i: {
    accountId: string;
    credentialId: string;
    publicKey: Uint8Array;
    counter: number;
    transports?: string[];
    label?: string;
    createdAt?: number;
  }): Promise<string>;
  findByCredentialId(id: string): Promise<StoredPasskey | null>;
  listForAccount(accountId: string): Promise<StoredPasskey[]>;
  updateCounter(id: string, counter: number, usedAt: number): Promise<void | boolean>;
  remove(i: { id: string; accountId: string }): Promise<boolean>;
}
export interface ChallengeStore {
  put(kind: ChallengeKind, id: string, c: PendingChallenge): Promise<void>;
  take(kind: ChallengeKind, id: string): Promise<PendingChallenge | null>;
}
export const EnrollFailures: Failures<{ not_allowed: {}; expired: {}; invalid: {} }> =
  defineFailures({ not_allowed: z.object({}), expired: z.object({}), invalid: z.object({}) });
export type EnrollFailure = FailureOf<typeof EnrollFailures>;
export const PasskeyRevokeFailures: Failures<{ not_allowed: {}; not_found: {} }> = defineFailures({
  not_allowed: z.object({}),
  not_found: z.object({}),
});
export type PasskeyRevokeFailure = FailureOf<typeof PasskeyRevokeFailures>;
export interface Passkeys<R extends string> {
  startRegistration(
    s: ValidSession<R>,
  ): Promise<Result<{ challengeId: string; options: CreationOptionsJSON }, NotAllowed>>;
  finishRegistration(
    s: ValidSession<R>,
    challengeId: string,
    r: RegistrationResponseJSON,
    label?: string,
  ): Promise<Result<{ passkeyId: string }, EnrollFailure>>;
  startLogin(): Promise<{ challengeId: string; options: RequestOptionsJSON }>;
  finishLogin(i: {
    challengeId: string;
    response: AuthenticationResponseJSON;
    carrier: Carrier;
    rateKey: string;
    audience?: string;
    label?: string;
  }): Promise<Result<Minted<R>, LoginFailure>>;
  list(
    accountId: string,
  ): Promise<{ id: string; label: string | null; createdAt: number; lastUsedAt: number | null }[]>;
  revoke(s: ValidSession<R>, id: string): Promise<Result<void, PasskeyRevokeFailure>>;
}
export function createPasskeys<R extends string>(
  auth: Auth<R>,
  store: PasskeyStore,
  o: {
    rpId: string;
    rpName: string;
    origins: readonly string[];
    webauthn: WebAuthnLib;
    clock: Clock;
    random: Random;
    challengeTtlMs?: number;
    limiter?: RateLimiter;
    challenges?: ChallengeStore;
    userVerification?: "required" | "preferred";
  },
): Passkeys<R> {
  const {
    webauthn,
    random,
    clock,
    rpId: rpID,
    rpName,
    userVerification = "required",
    challengeTtlMs: ttl = 120000,
  } = o;
  invariant(
    Number.isSafeInteger(ttl) &&
      ttl > 0 &&
      rpID.length > 0 &&
      rpName.length > 0 &&
      o.origins.length > 0,
    "invalid relying party or lifetime",
  );
  const expectedOrigin = [...o.origins];
  const challenges = o.challenges ?? memoryChallengeStore({ maxPendingPerKind: 256, clock });
  const limiter = o.limiter ?? memoryRateLimiter({ clock, maxKeys: 4096, whenFull: "deny" });
  const lane = createKeyedLane();

  async function allowed(s: ValidSession<R>) {
    const account = await auth.accounts.get(s.accountId);
    if (!account || account.disabled || s.parentSessionId !== null) return false;
    if (s.method === "passkey") return true;
    if (s.method !== "password" && s.method !== "magic_link" && s.method !== "loopback_link")
      return false;
    return (
      auth.credentialPolicy.recovery ||
      (!account.passkeyCount && !(await store.listForAccount(s.accountId)).length)
    );
  }
  async function update(id: string) {
    const status = await auth.accounts.setPasskeyCount(id, (await store.listForAccount(id)).length);
    invariant(status.ok, "account disappeared");
  }

  const verification = {
    expectedOrigin,
    expectedRPID: rpID,
    requireUserVerification: userVerification === "required",
  };
  return {
    async startRegistration(s) {
      if (!(await allowed(s)))
        return err(EnrollFailures.make("not_allowed", "passkey session required"));
      const existing = await store.listForAccount(s.accountId);
      const options = await webauthn.generateRegistrationOptions({
        rpID,
        rpName,
        userName: (await auth.accounts.get(s.accountId))?.identifier ?? s.accountId,
        userID: userId(s.accountId),
        challenge: random.bytes(32).slice(),
        timeout: ttl,
        attestationType: "none",
        authenticatorSelection: {
          residentKey: "required",
          requireResidentKey: true,
          userVerification,
        },
        excludeCredentials: existing.map((r) => ({ id: r.credentialId })),
      });
      const challengeId = randomToken(random);
      await challenges.put("registration", challengeId, {
        challenge: options.challenge,
        expiresAt: clock.now() + ttl,
        accountId: s.accountId,
        sessionId: s.sessionId,
      });
      return ok({ challengeId, options });
    },
    async finishRegistration(s, id, response, label) {
      const c = await challenges.take("registration", id);
      if (!c || c.expiresAt <= clock.now())
        return err(EnrollFailures.make("expired", "expired challenge"));
      if (c.accountId !== s.accountId || c.sessionId !== s.sessionId)
        return err(EnrollFailures.make("not_allowed", "wrong session"));
      const result = await webauthn
        .verifyRegistrationResponse({ ...verification, response, expectedChallenge: c.challenge })
        .catch(() => null);
      const credential = result?.registrationInfo?.credential;
      if (!result?.verified || !credential || credential.id !== response.id)
        return err(EnrollFailures.make("invalid", "invalid response"));
      return lane.run(s.accountId, async () => {
        if (!(await allowed(s)))
          return err(EnrollFailures.make("not_allowed", "passkey session required"));
        if (await store.findByCredentialId(credential.id))
          return err(EnrollFailures.make("invalid", "duplicate credential"));
        const passkeyId = await store.insert({
          accountId: s.accountId,
          credentialId: credential.id,
          publicKey: credential.publicKey,
          counter: credential.counter,
          createdAt: clock.now(),
          ...(credential.transports ? { transports: credential.transports } : {}),
          ...(label !== undefined ? { label } : {}),
        });
        if (!passkeyId) return err(EnrollFailures.make("invalid", "duplicate credential"));
        await update(s.accountId);
        return ok({ passkeyId });
      });
    },
    async startLogin() {
      const options = await webauthn.generateAuthenticationOptions({
        rpID,
        challenge: random.bytes(32).slice(),
        timeout: ttl,
        userVerification,
      });
      const challengeId = randomToken(random);
      await challenges.put("login", challengeId, {
        challenge: options.challenge,
        expiresAt: clock.now() + ttl,
      });
      return { challengeId, options };
    },
    async finishLogin({ challengeId, response, rateKey, carrier, audience, label }) {
      const ticket = await limiter.take([
        { name: "passkey", key: rateKey, limit: 10, windowMs: 60000 },
      ]);
      if (!ticket.ok)
        return err(
          LoginFailures.make("rate_limited", "try later", {
            retryAfterMs: ticket.error.retryAfterMs,
          }),
        );
      const c = await challenges.take("login", challengeId);
      if (!c || c.expiresAt <= clock.now()) return invalid();
      const found = await store.findByCredentialId(response.id);
      if (!found) return invalid();
      return lane.run(found.accountId, async () => {
        const row = await store.findByCredentialId(response.id);
        if (
          !row ||
          row.accountId !== found.accountId ||
          response.response.userHandle !== encodeBase64url(userId(row.accountId))
        )
          return invalid();
        const verified = await webauthn
          .verifyAuthenticationResponse({
            ...verification,
            response,
            expectedChallenge: c.challenge,
            credential: {
              id: row.credentialId,
              counter: row.counter,
              publicKey: row.publicKey.slice(),
            },
          })
          .catch(() => null);
        if (!verified?.verified) return invalid();
        const n = verified.authenticationInfo.newCounter;
        if ((row.counter || n) && n <= row.counter) return invalid();
        const account = await auth.accounts.get(row.accountId);
        if (!account || account.disabled) return invalid();
        if ((await store.updateCounter(row.id, n, clock.now())) === false) return invalid();
        const fresh = await store.findByCredentialId(row.credentialId);
        if (!fresh || fresh.id !== row.id || fresh.counter !== n) return invalid();
        const minted = await auth
          .mintSession(row.accountId, {
            method: "passkey",
            carrier,
            ...(audience === undefined ? {} : { audience }),
            ...(label === undefined ? {} : { label }),
          })
          .catch(() => null);
        if (!minted) return invalid();
        await limiter.refund(ticket.value);
        return ok(minted);
      });
    },
    async list(accountId) {
      return (await store.listForAccount(accountId)).map(
        ({ id, label, createdAt, lastUsedAt }) => ({ id, label, createdAt, lastUsedAt }),
      );
    },
    async revoke(s, id) {
      return lane.run(s.accountId, async () => {
        if (!(await allowed(s)))
          return err(PasskeyRevokeFailures.make("not_allowed", "passkey session required"));
        if (!(await store.remove({ id, accountId: s.accountId })))
          return err(PasskeyRevokeFailures.make("not_found", "unknown passkey"));
        await update(s.accountId);
        return ok(undefined);
      });
    },
  };
}
export function memoryChallengeStore({
  maxPendingPerKind: max,
  clock,
}: {
  maxPendingPerKind: number;
  clock: Pick<Clock, "now">;
}): ChallengeStore {
  invariant(Number.isSafeInteger(max) && max > 0, "invalid challenge limit");
  const rows: Record<ChallengeKind, Map<string, PendingChallenge>> = {
    login: new Map(),
    registration: new Map(),
  };
  return {
    async put(kind, id, c) {
      const map = rows[kind];
      for (const [key, value] of map)
        if (key === id || value.expiresAt <= clock.now()) map.delete(key);
      if (c.expiresAt <= clock.now()) return;
      for (const key of map.keys()) {
        if (map.size < max) break;
        map.delete(key);
      }
      map.set(id, { ...c });
    },
    async take(kind, id) {
      const c = rows[kind].get(id);
      rows[kind].delete(id);
      return c && c.expiresAt > clock.now() ? c : null;
    },
  };
}

const userId = (id: string) => new TextEncoder().encode(id);

const invalid = () => err(LoginFailures.make("invalid_credentials", "invalid credentials"));
