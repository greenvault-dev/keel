/// <reference types="node" />
// Node subpath: the process environment and the file system as an EnvSource, and loadOrExit for boot.

import { readFileSync, writeSync } from "node:fs";
import { type Logger, noopLogger } from "@keel-kit/log";
import { err, ok, type Result } from "@keel-kit/result";
import type { EnvContract, EnvSource, Loaded } from "./contract.ts";
import { type EnvProblem, type ReadFailure, ReadFailures } from "./failures.ts";
import { formatProblems } from "./problems.ts";
import type { EnvShape } from "./spec.ts";

/** A copy of process.env taken now, and files read from disk as UTF-8 (a relative path from the working folder). */
export function processEnvSource(): EnvSource {
  const env: Readonly<Record<string, string | undefined>> = Object.freeze({ ...process.env });
  return { env, readFile };
}

function readFile(path: string): Result<string, ReadFailure> {
  try {
    return ok(readFileSync(path, "utf8"));
  } catch (thrown) {
    const code: unknown =
      typeof thrown === "object" && thrown !== null ? Reflect.get(thrown, "code") : undefined;
    if (code === "ENOENT" || code === "ENOTDIR")
      return err(ReadFailures.make("not_found", "no such file", undefined, thrown));
    if (code === "EISDIR")
      return err(ReadFailures.make("is_directory", "a directory, not a file", undefined, thrown));
    if (code === "EACCES" || code === "EPERM")
      return err(ReadFailures.make("permission_denied", "permission denied", undefined, thrown));
    return err(ReadFailures.make("unreadable", "the file cannot be read", undefined, thrown));
  }
}

/**
 * Loads the contract at boot. On success logs `env.loaded` with the mode and returns the values. On
 * failure writes every problem to standard error (synchronously, so nothing is lost on exit), logs
 * `env.invalid` with each problem's kind and name, and exits with code 1.
 */
export function loadOrExit<S extends EnvShape>(
  c: EnvContract<S>,
  o?: { source?: EnvSource; logger?: Logger },
): Loaded<S> {
  const logger = o?.logger ?? noopLogger;
  const result = c.load(o?.source ?? processEnvSource());
  if (!result.ok) exit(result.error.problems, logger);
  logger.info("env.loaded", { mode: result.value.mode, prefix: c.prefix });
  return result.value;
}

function exit(problems: readonly EnvProblem[], logger: Logger): never {
  logger.error("env.invalid", { problems: problems.map((p) => ({ kind: p.kind, name: p.name })) });
  writeSync(2, `${formatProblems(problems)}\n`);
  process.exit(1);
}
