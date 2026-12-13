// Asks killGroup to signal this process's own group, a group led by this process and one led by its parent,
// and prints whether each was refused, as one JSON line. The test runs it under a shell in a group of its
// own, so a refusal that regressed would end only that shell and this process, never the test runner.

import { systemClock } from "@keel-kit/base";
import { isInvariantError } from "@keel-kit/result";
import { killGroup, ownProcessGroup } from "../../src/kill.ts";

const clock = systemClock();
const refused: boolean[] = [];
for (const pgid of [ownProcessGroup() ?? process.pid, process.pid, process.ppid]) {
  refused.push(
    await killGroup(pgid, { graceMs: 0, clock }).then(
      () => false,
      (e: unknown) => isInvariantError(e),
    ),
  );
}
process.stdout.write(`${JSON.stringify(refused)}\n`);
