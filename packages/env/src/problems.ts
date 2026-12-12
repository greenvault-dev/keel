// The text form of a failed load, shared by loadOrExit and the keel-env bin.

import type { EnvProblem } from "./failures.ts";

/** The first line of a failed load's text, and the message of its EnvFailure. */
export function problemsHeading(problems: readonly EnvProblem[]): string {
  return `environment invalid: ${problems.length} ${problems.length === 1 ? "problem" : "problems"}`;
}

/** One line per problem, kind then message: what an operator reads when boot fails. Never a secret's value. */
export function formatProblems(problems: readonly EnvProblem[]): string {
  return [problemsHeading(problems), ...problems.map((p) => `  ${p.kind}: ${p.message}`)].join(
    "\n",
  );
}
