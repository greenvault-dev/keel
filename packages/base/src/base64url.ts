// base64url (RFC 4648, section 5) in both directions, without the platform's Buffer or atob.

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const VALUE: ReadonlyMap<string, number> = new Map(ALPHABET.split("").map((c, i) => [c, i]));

/** The bytes as base64url without padding. */
export function encodeBase64url(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i] ?? 0;
    const b = bytes[i + 1] ?? 0;
    const c = bytes[i + 2] ?? 0;
    const n = (a << 16) | (b << 8) | c;
    const left = bytes.length - i;
    out += ALPHABET[(n >> 18) & 63];
    out += ALPHABET[(n >> 12) & 63];
    if (left > 1) out += ALPHABET[(n >> 6) & 63];
    if (left > 2) out += ALPHABET[n & 63];
  }
  return out;
}

/**
 * The bytes of a base64url text, or undefined when it is not one. Trailing `=` padding is tolerated when it
 * makes the length a multiple of 4; any other character outside the url-safe alphabet, a length that leaves
 * a lone character, or non-zero trailing bits refuse the text, so every byte string has one accepted
 * unpadded spelling. Linear in the length of the text, whatever it holds.
 */
export function decodeBase64url(text: string): Uint8Array | undefined {
  let end = text.length;
  // A scan, not a regex: `/=+$/` backtracks quadratically on a long run of `=` that is not at the end.
  while (end > 0 && text.charCodeAt(end - 1) === 0x3d) end -= 1;
  if (end % 4 === 1) return undefined;
  if (end !== text.length && text.length % 4 !== 0) return undefined;
  const out = new Uint8Array(Math.floor((end * 3) / 4));
  let acc = 0;
  let bits = 0;
  let at = 0;
  for (let i = 0; i < end; i += 1) {
    const v = VALUE.get(text.charAt(i));
    if (v === undefined) return undefined;
    acc = (acc << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[at] = (acc >> bits) & 0xff;
      at += 1;
    }
    acc &= (1 << bits) - 1;
  }
  return acc === 0 ? out : undefined;
}
