import type { Random } from "@keel-kit/base";
import { InvariantError } from "@keel-kit/result";
import type { Cursor } from "./types.ts";

const EPOCH = /^[a-z2-7]{1,26}$/;
const SEQ = /^(0|[1-9][0-9]*)$/;
const BASE32 = "abcdefghijklmnopqrstuvwxyz234567";

/** True for a valid epoch: 1 to 26 characters of lower-case base32. */
export function isEpoch(s: string): boolean {
  return EPOCH.test(s);
}

/**
 * "<epoch>.<seq>", the form parseCursor reads back. A cursor whose epoch is not [a-z2-7]{1,26} or whose
 * seq is not a whole number from 0 is a bug and throws InvariantError, so no cursor is handed out that
 * would later be refused.
 */
export function formatCursor(c: Cursor): string {
  if (!isEpoch(c.epoch))
    throw new InvariantError(`cursor epoch ${JSON.stringify(c.epoch)} is not [a-z2-7]{1,26}`);
  if (!Number.isSafeInteger(c.seq) || c.seq < 0)
    throw new InvariantError(`cursor seq ${c.seq} is not a whole number from 0`);
  return `${c.epoch}.${c.seq}`;
}

/** Reads "<epoch>.<seq>", split at the last "."; undefined for anything else. */
export function parseCursor(s: string): Cursor | undefined {
  const dot = s.lastIndexOf(".");
  if (dot < 0) return undefined;
  const epoch = s.slice(0, dot);
  const digits = s.slice(dot + 1);
  if (!isEpoch(epoch) || !SEQ.test(digits)) return undefined;
  const seq = Number(digits);
  if (!Number.isSafeInteger(seq)) return undefined;
  return { epoch, seq };
}

/** The bytes as lower-case base32 without padding: 5 bits per character. */
function base32(bytes: Uint8Array): string {
  let out = "";
  let bits = 0;
  let value = 0;
  for (const byte of bytes) {
    value = ((value << 8) | byte) & 0xffff;
    bits += 8;
    while (bits >= 5) {
      out += BASE32[(value >> (bits - 5)) & 31] ?? "a";
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32[(value << (5 - bits)) & 31] ?? "a";
  return out;
}

/** 16 random bytes give 26 base32 characters, the longest epoch. */
const EPOCH_BYTES = 16;

/**
 * The default epoch source: 128 random bits from the given Random, as 26 base32 characters. Epochs
 * carry no order; they only tell seq spaces apart, so they need to be unique, not sortable.
 */
export function randomEpoch(random: Random): () => string {
  return () => base32(random.bytes(EPOCH_BYTES));
}
