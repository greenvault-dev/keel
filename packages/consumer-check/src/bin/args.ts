// The argument rules the three bins share: -h and --help print usage and succeed, and anything a bin
// does not understand (an unknown flag, a missing or an extra argument) stops it before it acts.
// The launcher applies them before it loads a bin's body, so this module loads without
// @keel-kit/result and zod (see plain-result.ts): help works whatever is linked.

import { parseArgs } from "node:util";
import type { Result } from "@keel-kit/result";
import { ownVersion } from "../own-scope.ts";
import { err, ok } from "../plain-result.ts";

export interface BinArgsFailure {
  readonly kind: "invalid_arguments";
  readonly message: string;
}

function invalid(message: string): BinArgsFailure {
  return { kind: "invalid_arguments", message };
}

/** What to do: print usage, or act on the positionals. */
export interface BinArgs {
  readonly help: boolean;
  readonly positionals: readonly string[];
}

/** Splits argv (without node and the script) into positionals, within [min, max] of them. */
export function parseBinArgs(
  argv: readonly string[],
  min: number,
  max: number,
): Result<BinArgs, BinArgsFailure> {
  // Parsed leniently, then judged here: Node's own message for an unknown option is long and its
  // quotes do not balance.
  let parsed;
  try {
    parsed = parseArgs({
      args: [...argv],
      options: { help: { type: "boolean", short: "h" } },
      allowPositionals: true,
      strict: false,
      tokens: true,
    });
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e);
    return err(invalid(reason));
  }
  for (const token of parsed.tokens) {
    if (token.kind !== "option") continue;
    if (token.name !== "help") {
      const reason = `unknown option "${token.rawName}"`;
      return err(invalid(reason));
    }
    if (token.value !== undefined) {
      const reason = `option "${token.rawName}" takes no value`;
      return err(invalid(reason));
    }
  }
  const { positionals } = parsed;
  if (parsed.values["help"] === true) return ok({ help: true, positionals });
  if (positionals.length < min) {
    return err(invalid("missing arguments"));
  }
  if (positionals.length > max) {
    const reason = `unexpected argument "${positionals[max]}"`;
    return err(invalid(reason));
  }
  return ok({ help: false, positionals });
}

/** A bin's usage text and how many positionals it takes. */
export interface BinUsage {
  readonly usage: string;
  readonly min: number;
  readonly max: number;
}

/**
 * Applies the shared rules: prints usage for help (exit 0) or for an argument error (exit 2) and
 * returns undefined; otherwise returns the positionals for the bin to act on.
 */
export function binArgs(
  name: string,
  { usage, min, max }: BinUsage,
): readonly string[] | undefined {
  if (process.argv.length === 3 && process.argv[2] === "--version") {
    console.log(ownVersion);
    return undefined;
  }
  const parsed = parseBinArgs(process.argv.slice(2), min, max);
  if (!parsed.ok) {
    console.error(`${name}: ${parsed.error.message}\nusage: ${usage}`);
    process.exitCode = 2;
    return undefined;
  }
  if (parsed.value.help) {
    console.log(
      `usage: ${usage}\n  ${name} --version    Print the installed consumer-check version.`,
    );
    return undefined;
  }
  return parsed.value.positionals;
}
