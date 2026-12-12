// The failure sets of env: one problem per misconfigured variable, the failure that carries them all, and
// the read failure of a secret file.

import { defineFailures, type FailureOf, type Failures } from "@keel-kit/result";
import { z } from "zod";

/**
 * One problem with the environment. `name` is the variable to fix: the variable itself, its `_FILE`
 * variable for a file problem, a group member, a switch, or the name of an envOneOf. A message never
 * carries a secret's value, and neither does a cause. An invalid non-secret's message is zod's issue
 * messages, which a custom message may make quote the value; every other message names variables and fixed
 * reasons only. A file problem never gives the path its `_FILE` variable holds, as an operator may have put
 * the secret itself there: `file_unreadable` says why (not found, not a file, no permission, unreadable)
 * and carries a ReadFailure of that kind alone as its cause, `file_empty` carries none.
 */
export const EnvProblems: Failures<{
  missing: { name: string };
  invalid: { name: string };
  value_and_file: { name: string };
  file_unreadable: { name: string };
  file_empty: { name: string };
  partial_group: { name: string };
  stray_while_off: { name: string };
  conflicting_groups: { name: string };
  none_of_required: { name: string };
  unknown_prefixed: { name: string };
}> = defineFailures({
  missing: z.object({ name: z.string() }),
  invalid: z.object({ name: z.string() }),
  value_and_file: z.object({ name: z.string() }),
  file_unreadable: z.object({ name: z.string() }),
  file_empty: z.object({ name: z.string() }),
  partial_group: z.object({ name: z.string() }),
  stray_while_off: z.object({ name: z.string() }),
  conflicting_groups: z.object({ name: z.string() }),
  none_of_required: z.object({ name: z.string() }),
  unknown_prefixed: z.object({ name: z.string() }),
});
export type EnvProblem = FailureOf<typeof EnvProblems>;

/** A load that found any problem fails with all of them, in declaration order. */
export const EnvFailures: Failures<{ env_invalid: { problems: EnvProblem[] } }> = defineFailures({
  env_invalid: z.object({ problems: z.array(z.custom<EnvProblem>((v) => EnvProblems.is(v))) }),
});
export type EnvFailure = FailureOf<typeof EnvFailures>;

/**
 * Why an EnvSource could not read a secret file: no such file, a directory, something else that is not a
 * regular file (a device, a FIFO, a socket), no permission, or anything else. A load keeps only the kind
 * (see READ_FAILURE_TEXT): the message and cause a source gives are dropped, as they may quote the path.
 */
export const ReadFailures: Failures<{
  not_found: {};
  is_directory: {};
  not_a_file: {};
  permission_denied: {};
  unreadable: {};
}> = defineFailures({
  not_found: z.object({}),
  is_directory: z.object({}),
  not_a_file: z.object({}),
  permission_denied: z.object({}),
  unreadable: z.object({}),
});
export type ReadFailure = FailureOf<typeof ReadFailures>;

/** The reason a problem gives for each kind of ReadFailure, and the message of the one it carries. */
export const READ_FAILURE_TEXT: Readonly<Record<ReadFailure["kind"], string>> = {
  not_found: "not found",
  is_directory: "not a file",
  not_a_file: "not a file",
  permission_denied: "no permission",
  unreadable: "unreadable",
} satisfies Record<ReadFailure["kind"], string>;

/** A ReadFailure of one kind with its fixed message; `cause` is for a source's own caller only. */
export function readFailure(kind: ReadFailure["kind"], cause?: unknown): ReadFailure {
  return ReadFailures.make(kind, READ_FAILURE_TEXT[kind], undefined, cause);
}
