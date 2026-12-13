// The key-file seam and the key pair, neutral so the contract and the fake in ./testing can name them.
// nodeKeyFile, the real one, is in vapid.ts.

import type { ReadFailure } from "@keel-kit/env";
import type { FileFailure } from "@keel-kit/file-store";
import type { Result } from "@keel-kit/result";

/** A key pair as text: base64url, the public key 65 bytes and the private key 32. */
export interface KeyPair {
  publicKey: string;
  privateKey: string;
}

/** The key file, synchronous: resolveVapid runs once at boot. */
export interface KeyFileSeam {
  read(path: string): Result<string, ReadFailure>;
  /**
   * Creates the file with mode 0600 only when it does not exist, never showing a partly written file:
   * "exists" when another process got there first, whose file then stands. The first of several processes
   * booting on one volume wins.
   */
  create(path: string, text: string): Result<"created" | "exists", FileFailure>;
  /** Replaces the file atomically with mode 0600, never widening an existing file's mode. */
  write(path: string, text: string): Result<void, FileFailure>;
}
