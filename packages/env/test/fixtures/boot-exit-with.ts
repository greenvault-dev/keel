// A check after the load that finds a problem: exitWithProblems reports it as loadOrExit reports a failed
// load. Log lines go to standard output, so a test sees what it logs.
import { writeSync } from "node:fs";
import type { Fields, Logger } from "@keel-kit/log";
import { err } from "@keel-kit/result";
import { z } from "zod";
import { defineEnv, envVar, ReadFailures } from "../../src/index.ts";
import { exitWithProblems } from "../../src/node.ts";

const logger: Logger = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: (event: string, fields?: Fields): void => {
    writeSync(1, `${JSON.stringify({ event, ...fields })}\n`);
  },
  child: () => logger,
};

const env = defineEnv({
  prefix: "X_",
  vars: { PORT: envVar(z.coerce.number(), { description: "Port." }) },
});
const loaded = env.load({
  env: {},
  readFile: () => err(ReadFailures.make("not_found", "no file", {})),
});
if (loaded.ok) {
  process.stdout.write("unexpected\n");
} else {
  exitWithProblems(loaded.error.problems, { logger });
}
process.stdout.write("after\n");
