import { invariant } from "@keel-kit/result";
import { encodeBase64url } from "./base64url.ts";

/** Randomness, injected: n random bytes. */
export interface Random {
  bytes(n: number): Uint8Array;
}

// getRandomValues fills at most 65536 bytes per call.
const CHUNK = 65_536;

/** The platform's cryptographic random source (`crypto.getRandomValues`). */
export const systemRandom: Random = {
  bytes(n) {
    checkCount(n);
    const out = new Uint8Array(n);
    for (let at = 0; at < n; at += CHUNK) crypto.getRandomValues(out.subarray(at, at + CHUNK));
    return out;
  },
};

export function checkCount(n: number): void {
  invariant(Number.isSafeInteger(n) && n >= 0, "random byte count must be a whole number >= 0");
}

/** A url-safe token of `bytes` random bytes (default 32), base64url without padding. */
export function randomToken(random: Random, bytes = 32): string {
  invariant(Number.isSafeInteger(bytes) && bytes > 0, "a token needs at least one byte");
  return encodeBase64url(random.bytes(bytes));
}

// Six bytes give 48 bits, enough for any delay or index keel draws.
const SPAN = 2 ** 48;

/** A uniform whole number in [0, maxExclusive), by rejection sampling. maxExclusive is 1 to 2^48. */
export function randomInt(random: Random, maxExclusive: number): number {
  invariant(
    Number.isSafeInteger(maxExclusive) && maxExclusive >= 1 && maxExclusive <= SPAN,
    "randomInt needs a whole maxExclusive from 1 to 2^48",
  );
  const limit = SPAN - (SPAN % maxExclusive);
  for (;;) {
    const b = random.bytes(6);
    let n = 0;
    for (const byte of b) n = n * 256 + byte;
    if (n < limit) return n % maxExclusive;
  }
}
