import {
  type Contract,
  defineContract,
  type RunOptions,
  runContract,
  type TestApi,
} from "@keel-kit/contract-kit";
import type { ChallengeStore, PasskeyStore, WebAuthnLib } from "./index.ts";
export const passkeyStoreContract: Contract<PasskeyStore> = defineContract<PasskeyStore>(
  "passkey-store",
  [
    {
      name: "credential uniqueness, counter monotonicity and account boundaries",
      async run(s, c) {
        const input = {
          credentialId: "credential",
          accountId: "member",
          counter: 1,
          publicKey: new Uint8Array([0, 8, 255]),
          createdAt: 9,
        };
        const id = await s.insert(input);
        c.equal(await s.insert({ ...input, accountId: "other" }), "");
        c.equal(await s.remove({ id, accountId: "other" }), false);
        await s.updateCounter(id, 2, 20);
        await s.updateCounter(id, 1, 25);
        const expected = { ...input, id, counter: 2, label: null, lastUsedAt: 20 };
        c.equal(await s.findByCredentialId(input.credentialId), expected);
        c.equal(await s.listForAccount(input.accountId), [expected]);
        c.equal(await s.remove({ id, accountId: input.accountId }), true);
        c.equal(await s.findByCredentialId(input.credentialId), null);
      },
    },
  ],
);
export const challengeStoreContract: Contract<ChallengeStore> = defineContract<ChallengeStore>(
  "challenge-store",
  [
    {
      name: "single use and separate namespaces",
      async run(s, c) {
        const pending = { challenge: "challenge", expiresAt: Number.MAX_SAFE_INTEGER };
        await s.put("login", "id", pending);
        c.equal(await s.take("registration", "id"), null);
        c.equal(await s.take("login", "id"), pending);
        c.equal(await s.take("login", "id"), null);
      },
    },
  ],
);
export const webauthnContract: Contract<WebAuthnLib> = defineContract<WebAuthnLib>("webauthn", [
  {
    name: "uses provided challenges for both ceremonies",
    async run(w, c) {
      const challenge = new Uint8Array(32).fill(1),
        rpID = "example.org";
      const a = await w.generateRegistrationOptions({
        challenge,
        rpID,
        rpName: "Test",
        userName: "member",
        userID: challenge,
      });
      const b = await w.generateAuthenticationOptions({ challenge, rpID });
      c.equal(a.challenge, b.challenge);
      c.equal(a.rp.id, rpID);
      c.equal(b.allowCredentials ?? [], []);
    },
  },
]);
export function describePasskeyStoreConformance(
  make: () => PasskeyStore | Promise<PasskeyStore>,
  api: TestApi,
  o?: RunOptions,
): void {
  runContract(passkeyStoreContract, make, api, o);
}
export function describeChallengeStoreConformance(
  make: () => ChallengeStore | Promise<ChallengeStore>,
  api: TestApi,
  o?: RunOptions,
): void {
  runContract(challengeStoreContract, make, api, o);
}
export function describeWebauthnConformance(
  make: () => WebAuthnLib | Promise<WebAuthnLib>,
  api: TestApi,
  o?: RunOptions,
): void {
  runContract(webauthnContract, make, api, o);
}
