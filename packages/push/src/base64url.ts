// KEPT COPY: base64url decoding. base owns the encoder (its random.ts) but exports no decoder; this module is
// the one place push decodes, kept until base owns one. Delete it then and import base's.

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const VALUE: ReadonlyMap<string, number> = new Map(ALPHABET.split("").map((c, i) => [c, i]));

/**
 * The bytes of a base64url text, or undefined when it is not one. Trailing `=` padding is tolerated; any
 * other character outside the url-safe alphabet, a length that leaves a lone character, or non-zero
 * trailing bits refuse the text. Linear in the length of the text, whatever it holds.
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
