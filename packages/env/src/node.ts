/// <reference types="node" />
// Node subpath: the process environment and the file system as an EnvSource, and loadOrExit for boot.

import { closeSync, constants, fstatSync, openSync, readSync, writeSync } from "node:fs";
import { errorCode } from "@keel-kit/base";
import { type Logger, noopLogger } from "@keel-kit/log";
import { err, ok, type Result } from "@keel-kit/result";
import type { EnvContract, EnvSource, Loaded } from "./contract.ts";
import { type EnvProblem, type ReadFailure, readFailure } from "./failures.ts";
import { formatProblems } from "./problems.ts";
import type { EnvShape } from "./spec.ts";

/** The largest secret file processEnvSource reads, 1 MiB; a larger one is `unreadable`. */
const MAX_SECRET_FILE_BYTES = 1024 * 1024;
const CHUNK_BYTES = 64 * 1024;

/**
 * A copy of process.env taken now, and secret files read from disk as UTF-8 (a relative path from the working
 * folder). Only a regular file is read, and only up to MAX_SECRET_FILE_BYTES: a directory is `is_directory`,
 * anything else that is not a regular file (`/dev/null` and other devices, a FIFO, a socket) is `not_a_file`,
 * and a larger file is `unreadable`, so no path makes a load wait or read without end.
 */
export function processEnvSource(): EnvSource {
  const env: Readonly<Record<string, string | undefined>> = Object.freeze({ ...process.env });
  return { env, readFile };
}

function readFile(path: string): Result<string, ReadFailure> {
  let fd: number;
  try {
    // Non-blocking, so opening a FIFO that has no writer returns at once; a regular file reads as usual.
    // Where the flag does not exist (Windows) it is undefined, which `|` reads as 0.
    fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
  } catch (thrown) {
    return err(failureOf(thrown));
  }
  try {
    // The open file is asked, not the path, so the path cannot change between the check and the read.
    const stat = fstatSync(fd);
    if (stat.isDirectory()) return err(readFailure("is_directory"));
    if (!stat.isFile()) return err(readFailure("not_a_file"));
    return readBounded(fd);
  } catch (thrown) {
    return err(failureOf(thrown));
  } finally {
    try {
      closeSync(fd);
    } catch {
      // Closing a file only read from has nothing left to report.
    }
  }
}

/** Reads to the end, or stops at the first byte past MAX_SECRET_FILE_BYTES: the file may grow while read. */
function readBounded(fd: number): Result<string, ReadFailure> {
  const chunks: Buffer[] = [];
  let total = 0;
  for (;;) {
    const chunk = Buffer.allocUnsafe(CHUNK_BYTES);
    const n = readSync(fd, chunk, 0, CHUNK_BYTES, null);
    if (n === 0) return ok(Buffer.concat(chunks, total).toString("utf8"));
    total += n;
    if (total > MAX_SECRET_FILE_BYTES) return err(readFailure("unreadable"));
    chunks.push(chunk.subarray(0, n));
  }
}

function failureOf(thrown: unknown): ReadFailure {
  const code = errorCode(thrown);
  // The thrown error quotes the path; a load drops it, a direct caller of readFile may want it.
  if (code === "ENOENT" || code === "ENOTDIR") return readFailure("not_found", thrown);
  if (code === "EISDIR") return readFailure("is_directory", thrown);
  if (code === "EACCES" || code === "EPERM") return readFailure("permission_denied", thrown);
  return readFailure("unreadable", thrown);
}

/**
 * Loads the contract at boot. On success logs `env.loaded` with the mode and returns the values. On
 * failure writes every problem to standard error (synchronously, so nothing is lost on exit), logs
 * `env.invalid` with each problem's kind and name, and exits with code 1. What it writes and logs carries
 * no secret's value and no path from a `_FILE` variable.
 */
export function loadOrExit<S extends EnvShape>(
  c: EnvContract<S>,
  o?: { source?: EnvSource; logger?: Logger },
): Loaded<S> {
  const logger = o?.logger ?? noopLogger;
  const result = c.load(o?.source ?? processEnvSource());
  if (!result.ok) exitWithProblems(result.error.problems, { logger });
  logger.info("env.loaded", { mode: result.value.mode, prefix: c.prefix });
  return result.value;
}

/**
 * What loadOrExit does with a failed load, for problems found after it (a check of loaded values that gives
 * an `env_invalid` failure, such as push's vapidSettings): logs `env.invalid` with each problem's kind and
 * name, writes formatProblems to standard error synchronously, and exits with code 1.
 */
export function exitWithProblems(problems: readonly EnvProblem[], o?: { logger?: Logger }): never {
  const logger = o?.logger ?? noopLogger;
  logger.error("env.invalid", { problems: problems.map((p) => ({ kind: p.kind, name: p.name })) });
  writeSync(2, `${formatProblems(problems)}\n`);
  process.exit(1);
}
