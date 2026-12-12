// The failure sets of env: one problem per misconfigured variable, the failure that carries them all, and
// the read failure of a secret file.

import { defineFailures, type FailureOf, type Failures } from "@keel-kit/result";
import { z } from "zod";

/**
 * One problem with the environment. `name` is the variable to fix: the variable itself, its `_FILE`
 * variable for a file problem, a group member, a switch, or the name of an envOneOf. A message never
 * carries a secret's value. An invalid non-secret's message is zod's issue messages, which a custom message
 * may make quote the value; a file problem's gives the path; every other message names variables only.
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

/** Why an EnvSource could not read a secret file. */
export const ReadFailures: Failures<{
  not_found: {};
  is_directory: {};
  permission_denied: {};
  unreadable: {};
}> = defineFailures({
  not_found: z.object({}),
  is_directory: z.object({}),
  permission_denied: z.object({}),
  unreadable: z.object({}),
});
export type ReadFailure = FailureOf<typeof ReadFailures>;
