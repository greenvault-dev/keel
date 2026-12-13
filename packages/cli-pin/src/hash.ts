// Hashing: sha256 in hex for installed files, sha512 SRI for tarballs, both computed in pieces.
import { createHash, type Hash } from "node:crypto";
import { closeSync, openSync, readSync } from "node:fs";

// One read per MiB into one reused buffer, so memory stays constant. Measured on a 288 MB binary: 64 KiB,
// 1 MiB and 4 MiB reads all hash in about 140 ms, so the size is not a lever.
const CHUNK = 1024 * 1024;
let buffer: Buffer | undefined;

/** The sha256 of a file in hex, read synchronously one MiB at a time. Throws what the file system throws. */
export function sha256FileSync(path: string): string {
  buffer ??= Buffer.allocUnsafe(CHUNK);
  const hash = createHash("sha256");
  const fd = openSync(path, "r");
  try {
    for (;;) {
      const n = readSync(fd, buffer, 0, CHUNK, null);
      if (n === 0) break;
      hash.update(buffer.subarray(0, n));
    }
  } finally {
    closeSync(fd);
  }
  return hash.digest("hex");
}

export const sha256 = (): Hash => createHash("sha256");
export const sha512 = (): Hash => createHash("sha512");

/** npm's integrity string of a finished sha512 hash. */
export const sri = (hash: Hash): string => `sha512-${hash.digest("base64")}`;

/**
 * The sha512 hashes an SRI string states, each as `sha512-<base64>` with any `?options` removed. An SRI
 * string may list several hashes, space separated (`sha512-… sha1-…`); the others are ignored.
 */
export function sha512Entries(integrity: string): string[] {
  return integrity
    .split(/\s+/)
    .filter((h) => h.startsWith("sha512-"))
    .map((h) => h.split("?")[0] ?? h);
}

/**
 * Whether a registry's stated integrity disagrees with the one expected: it states sha512 hashes and none
 * is the expected one. A statement without a sha512 hash states nothing cli-pin can check.
 */
export function integrityDisagrees(stated: string | undefined, expected: string): boolean {
  if (stated === undefined) return false;
  const hashes = sha512Entries(stated);
  return hashes.length > 0 && !hashes.includes(expected);
}
