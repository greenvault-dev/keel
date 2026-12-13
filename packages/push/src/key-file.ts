// The key-file seam and the key pair, neutral so the contract in ./testing can name them. The seam is generic
// in its write failure, so this file names no node package: nodeKeyFile, the real one in vapid.ts, and the
// memory fake in ./testing/key-file fail with file-store's FileFailure.

import type { ReadFailure } from "@keel-kit/env";
import type { FailureBase, Result } from "@keel-kit/result";

/** A key pair as text: base64url, the public key 65 bytes and the private key 32. */
export interface KeyPair {
  publicKey: string;
  privateKey: string;
}

/** The key file, synchronous: resolveVapid runs once at boot. `W` is the failure of create and write. */
export interface KeyFileSeam<W extends FailureBase = FailureBase> {
  read(path: string): Result<string, ReadFailure>;
  /**
   * Creates the file with mode 0600 only when it does not exist, never showing a partly written file:
   * "exists" when another process got there first, whose file then stands. The first of several processes
   * booting on one volume wins.
   */
  create(path: string, text: string): Result<"created" | "exists", W>;
  /** Replaces the file atomically with mode 0600, never widening an existing file's mode. */
  write(path: string, text: string): Result<void, W>;
}
