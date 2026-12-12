// Boots a contract whose schemas throw: a secret parsed as JSON, and a variable left unset. Log lines go
// to standard output, unredacted, so a test sees everything loadOrExit logs.
import { writeSync } from "node:fs";
import type { Fields, Logger } from "@keel-kit/log";
import { z } from "zod";
import { defineEnv, envVar } from "../../src/index.ts";
import { loadOrExit } from "../../src/node.ts";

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

const env = defineEnv({
  prefix: "T_",
  vars: {
    CREDS: envVar(
      z.string().transform((s): unknown => JSON.parse(s)),
      { description: "Service account JSON.", secret: true },
    ),
    PORT: envVar(z.coerce.number(), { description: "Port." }),
  },
});

loadOrExit(env, { logger });
process.stdout.write("booted\n");
