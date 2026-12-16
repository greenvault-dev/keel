import { type BackoffPolicy, type Random, randomInt } from "@keel-kit/base";
import { invariant } from "@keel-kit/result";

export { hashPairingCode, normalizePairingCode } from "./code.ts";
export const DEVICE_RETRY: BackoffPolicy = { baseMs: 60000, maxMs: 1800000, jitter: "full" };
const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export function newPairingCode(random: Random, length = 8): string {
  invariant(Number.isInteger(length) && length >= 6 && length <= 64, "invalid code length");
  return Array.from({ length }, () => alphabet[randomInt(random, alphabet.length)]).join("");
}
