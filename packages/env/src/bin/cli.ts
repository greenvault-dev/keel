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
  --version  print the installed env package version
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
  const file = isAbsolute(modulePath) ? modulePath : resolve(io.cwd, modulePath);
  let mod: unknown;
  try {
    mod = await import(pathToFileURL(file).href);
  } catch (thrown) {
    io.err(`keel-env: the module failed to load: ${describeThrown(thrown)}\n${SEE_FULL_ERROR}\n`);
    return EXIT.usage;
  }
  // From here the contract's own code runs (getters, a contract from another copy, a default's toJSON):
  // what it throws is described, never printed.
  try {
    return run(command, mod, exportName, io);
  } catch (thrown) {
    io.err(`keel-env: the contract threw ${describeThrown(thrown)}\n${SEE_FULL_ERROR}\n`);
    return EXIT.usage;
  }
}

function run(command: Command, mod: unknown, exportName: string | undefined, io: CliIo): number {
  const found = findContract(mod, exportName);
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

/** Printed under an error the app's code threw, whose message keel-env never prints. */
export const SEE_FULL_ERROR =
  "keel-env: its message is not shown, as it may quote the environment; run the module with node directly to see the full error";

const STANDARD_NAME = /^(?:[A-Z][A-Za-z0-9]{0,60})?(?:Error|Exception)$/;
const STANDARD_CODE = /^(?:ERR_[A-Z0-9_]{1,60}|E[A-Z0-9]{1,15})$/;

/** Reads a property of what the app's code threw, which may be a getter or a proxy that throws. */
function thrownField(thrown: unknown, key: string): unknown {
  if ((typeof thrown !== "object" || thrown === null) && typeof thrown !== "function")
    return undefined;
  try {
    return Reflect.get(thrown, key);
  } catch {
    return undefined;
  }
}

/**
 * What the app's code threw, by its name and code alone: the message may quote a value from the
 * environment. Either is shown only when it has the shape of a standard name (`SyntaxError`) or a Node
 * error code (`ERR_MODULE_NOT_FOUND`, `ENOENT`), so a name or code set to a value is not shown either.
 */
export function describeThrown(thrown: unknown): string {
  const name = thrownField(thrown, "name");
  const code = thrownField(thrown, "code");
  const shown = typeof name === "string" && STANDARD_NAME.test(name) ? name : "an error";
  return typeof code === "string" && STANDARD_CODE.test(code) ? `${shown} (${code})` : shown;
}

/** The contract the module exports, or why none could be used. */
function findContract(
  mod: unknown,
  exportName: string | undefined,
): EnvContract<EnvShape> | string {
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
