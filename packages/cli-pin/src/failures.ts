// The one failure set of cli-pin. Every expected outcome that is not an installed CLI is one of these.
import { defineFailures, type FailureOf, type Failures } from "@keel-kit/result";
import { z } from "zod";

/**
 * - `missing`: nothing is installed for the pin and platform.
 * - `unsupported_platform`: the pin has no record for the platform (or the host has no platform key).
 * - `mismatch`: a file differs from the pin. `file` is relative to the install (or names the tarball or a
 *   backend artifact); `expected` and `found` are sha256 or SRI strings, or `absent` / `present` /
 *   `directory` / `symlink` / `executable` words.
 * - `install_failed`: the registry, the network, the disk or a hostile tarball; the cause says which.
 * - `contended`: another installer holds the install lock and the caller chose not to wait.
 */
export const PinFailures: Failures<{
  missing: {};
  unsupported_platform: {};
  mismatch: { file: string; expected: string; found: string };
  install_failed: {};
  contended: {};
}> = defineFailures({
  missing: z.object({}),
  unsupported_platform: z.object({}),
  mismatch: z.object({ file: z.string(), expected: z.string(), found: z.string() }),
  install_failed: z.object({}),
  contended: z.object({}),
});
export type PinFailure = FailureOf<typeof PinFailures>;

/** The words a mismatch reports in place of a hash. */
export const ABSENT = "absent";
export const PRESENT = "present";
