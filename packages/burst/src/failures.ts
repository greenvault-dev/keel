// The one failure set of burst: every expected way a rented run does not happen.
import { defineFailures, type FailureOf, type Failures } from "@keel-kit/result";
import { z } from "zod";

/** The steps before the command, in order. A failure names the one that did not work. */
export const BURST_STEPS = ["snapshot", "machine", "connect", "copy", "setup", "image"] as const;
export type BurstStep = (typeof BURST_STEPS)[number];

export const BurstFailures: Failures<{
  /** The provider refused the token. */
  unauthorized: {};
  /** The provider answered with an error, or not at all (no status). */
  provider: { status?: number | undefined };
  /** A step before the command failed; nothing of the command ran. */
  step_failed: { step: BurstStep };
  /** The machine reached its expiry time. */
  expired: {};
  aborted: {};
}> = defineFailures({
  unauthorized: z.object({}),
  provider: z.object({ status: z.number().optional() }),
  step_failed: z.object({ step: z.enum(BURST_STEPS) }),
  expired: z.object({}),
  aborted: z.object({}),
});
export type BurstFailure = FailureOf<typeof BurstFailures>;
