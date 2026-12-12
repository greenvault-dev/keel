// Loads one contract of guard-env.ts, named by the first argument, over the process environment: with
// loadOrExit (second argument "exit") or with load(), printing the problems, their causes and the log lines.
// Then it waits a turn of the event loop, so a promise rejected unhandled would be reported.
import { writeSync } from "node:fs";
import { inspect } from "node:util";
import type { Fields, Logger } from "@keel-kit/log";
import { formatProblems } from "../../src/index.ts";
import { loadOrExit, processEnvSource } from "../../src/node.ts";
import { GUARD_ENVS } from "./guard-env.ts";

const at =
  (level: string) =>
  (event: string, fields?: Fields): void => {
    writeSync(1, `${JSON.stringify({ level, event, ...fields })}\n`);
  };
const logger: Logger = {
  debug: at("debug"),
  info: at("info"),
  warn: at("warn"),
  error: at("error"),
  child: () => logger,
};

const env = GUARD_ENVS[process.argv[2] ?? ""];
if (env === undefined) throw new Error("name a contract of guard-env.ts");
if (process.argv[3] === "exit") loadOrExit(env, { logger });
else {
  const r = env.load(processEnvSource());
  if (!r.ok) {
    process.stderr.write(`${formatProblems(r.error.problems)}\n`);
    process.stdout.write(`${inspect(r.error, { depth: 10, showHidden: true })}\n`);
    for (const p of r.error.problems) process.stdout.write(`${inspect(p.cause, { depth: 10 })}\n`);
  }
}
await new Promise((resolve) => setImmediate(resolve));
process.stdout.write("done\n");
