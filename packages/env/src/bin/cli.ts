/// <reference types="node" />
// keel-env example|manifest|check <module> [--export <name>]
// Loads a module that exports an EnvContract and prints its .env.example, prints its SecretManifest as JSON,
// or checks the process environment against it. Exit codes: 0 done, 1 the environment is invalid (check),
// 2 usage or the module could not be used.

import { isAbsolute, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import type { EnvContract } from "../contract.ts";
import { processEnvSource } from "../node.ts";
import { formatProblems } from "../problems.ts";
import type { EnvShape } from "../spec.ts";

export const USAGE = `usage: keel-env example|manifest|check <module> [--export <name>]
  example    print the .env.example text of the contract
  manifest   print the SecretManifest of the contract as JSON
  check      load the process environment against the contract and list every problem
  <module>   a module exporting the contract: its default export, the export named by --export, or its only contract export
exit codes: 0 done, 1 the environment is invalid, 2 usage or the module could not be used`;

export const COMMANDS = ["example", "manifest", "check"] as const;
export type Command = (typeof COMMANDS)[number];

export const EXIT: { readonly ok: 0; readonly invalid: 1; readonly usage: 2 } = {
  ok: 0,
  invalid: 1,
  usage: 2,
};

export interface CliIo {
  readonly cwd: string;
  out(text: string): void;
  err(text: string): void;
}

const argsSchema = z.union([
  z.tuple([z.literal("--help")]),
  z.tuple([z.literal("-h")]),
  z.tuple([z.enum(COMMANDS), z.string().min(1)]),
  z.tuple([z.enum(COMMANDS), z.string().min(1), z.literal("--export"), z.string().min(1)]),
]);

const isContract = (v: unknown): v is EnvContract<EnvShape> =>
  typeof v === "object" &&
  v !== null &&
  typeof Reflect.get(v, "prefix") === "string" &&
  ["load", "example", "manifest", "merge", "vars"].every(
    (m) => typeof Reflect.get(v, m) === "function",
  );
const contractSchema = z.custom<EnvContract<EnvShape>>(isContract);

export async function main(argv: readonly string[], io: CliIo): Promise<number> {
  const parsed = argsSchema.safeParse(argv.filter((a) => a !== "--"));
  if (!parsed.success) {
    io.err(`keel-env: unknown arguments\n${USAGE}\n`);
    return EXIT.usage;
  }
  const args = parsed.data;
  if (args[0] === "--help" || args[0] === "-h") {
    io.out(`${USAGE}\n`);
    return EXIT.ok;
  }
  const [command, modulePath, , exportName] = args;
  const found = await findContract(
    isAbsolute(modulePath) ? modulePath : resolve(io.cwd, modulePath),
    exportName,
  );
  if (typeof found === "string") {
    io.err(`keel-env: ${found}\n`);
    return EXIT.usage;
  }
  if (command === "example") {
    io.out(found.example());
    return EXIT.ok;
  }
  if (command === "manifest") {
    io.out(`${JSON.stringify(found.manifest(), null, 2)}\n`);
    return EXIT.ok;
  }
  const result = found.load(processEnvSource());
  if (!result.ok) {
    io.err(`${formatProblems(result.error.problems)}\n`);
    return EXIT.invalid;
  }
  io.out(`environment ok: mode ${result.value.mode}\n`);
  return EXIT.ok;
}

/** The contract the module exports, or why none could be used. */
async function findContract(
  file: string,
  exportName: string | undefined,
): Promise<EnvContract<EnvShape> | string> {
  let mod: unknown;
  try {
    mod = await import(pathToFileURL(file).href);
  } catch (thrown) {
    const reason = thrown instanceof Error ? thrown.message.split("\n")[0] : String(thrown);
    return `the module failed to load: ${reason}`;
  }
  if (typeof mod !== "object" || mod === null) return "the module has no exports";
  const exports = Object.entries(mod);
  if (exportName !== undefined) {
    const picked = contractSchema.safeParse(Reflect.get(mod, exportName));
    return picked.success ? picked.data : `the export ${exportName} is not an environment contract`;
  }
  const byDefault = contractSchema.safeParse(Reflect.get(mod, "default"));
  if (byDefault.success) return byDefault.data;
  const contracts = exports.flatMap(([, v]) => {
    const c = contractSchema.safeParse(v);
    return c.success ? [c.data] : [];
  });
  const [only] = contracts;
  if (only !== undefined && contracts.length === 1) return only;
  return contracts.length === 0
    ? "the module exports no environment contract"
    : `the module exports ${contracts.length} contracts; name one with --export`;
}
