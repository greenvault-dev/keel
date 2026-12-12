// The one failure set of the lock. Every expected outcome that is not a held lock is one of these; the
// lock never throws for a file-system condition.
import { PATH_ERRNOS, type PathErrno } from "@keel-kit/base/paths";
import { defineFailures, type FailureOf, type Failures } from "@keel-kit/result";
import { z } from "zod";
import { type LockHolder, LockHolderSchema } from "./holder.ts";

/** The errno an unusable lock reports; base/paths owns the set, shared with ensurePrivateDir. */
export type LockErrno = PathErrno;

export const LockFailures: Failures<{
  contended: { holder?: LockHolder };
  unusable: { path: string; errno: LockErrno };
  aborted: {};
}> = defineFailures({
  contended: z.object({ holder: LockHolderSchema.exactOptional() }),
  unusable: z.object({ path: z.string(), errno: z.enum(PATH_ERRNOS) }),
  aborted: z.object({}),
});
export type LockFailure = FailureOf<typeof LockFailures>;
