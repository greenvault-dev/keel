import { encodeBase64url } from "@keel-kit/base";
import type { WebAuthnLib } from "../index.ts";

function encode(v: string | Uint8Array | undefined) {
  return typeof v === "string" ? v : encodeBase64url(v ?? new Uint8Array());
}
export function fakeWebAuthn(): WebAuthnLib {
  return {
    async generateRegistrationOptions(o) {
      return {
        rp: { name: o.rpName, id: o.rpID },
        challenge: encode(o.challenge),
        user: { id: encode(o.userID), name: o.userName, displayName: o.userName },
        pubKeyCredParams: [{ type: "public-key", alg: -7 }],
      };
    },
    async generateAuthenticationOptions(o) {
      return { challenge: encode(o.challenge), rpId: o.rpID };
    },
    async verifyRegistrationResponse({ response, expectedChallenge }) {
      return {
        verified: response.response.clientDataJSON === expectedChallenge,
        registrationInfo: {
          credential: { id: response.id, counter: 0, publicKey: new Uint8Array([1]) },
        },
      };
    },
    async verifyAuthenticationResponse({ response, expectedChallenge, credential }) {
      return {
        verified:
          response.response.clientDataJSON === expectedChallenge && credential.id === response.id,
        authenticationInfo: { newCounter: credential.counter + 1 },
      };
    },
  };
}
