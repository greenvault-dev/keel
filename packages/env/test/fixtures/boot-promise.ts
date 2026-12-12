// Loads promiseEnv over the process environment: with loadOrExit (argument "exit"), or with load() and
// formatProblems, then waits a turn of the event loop, so a promise rejected unhandled would be reported.
import { formatProblems } from "../../src/index.ts";
import { loadOrExit, processEnvSource } from "../../src/node.ts";
import { promiseEnv } from "./promise-env.ts";

if (process.argv[2] === "exit") loadOrExit(promiseEnv);
else {
  const r = promiseEnv.load(processEnvSource());
  if (!r.ok) process.stderr.write(`${formatProblems(r.error.problems)}\n`);
}
await new Promise((resolve) => setImmediate(resolve));
process.stdout.write("done\n");
