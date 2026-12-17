import { parseArgs } from "node:util";
import { type Json, systemClock } from "@keel-kit/base";
import {
  type DriveErrorCode,
  type DriveFailure,
  DriveFailures,
  type Envelope,
  RESOURCE_TYPES,
  toEnvelope,
} from "@keel-kit/drive";
import { err, type Result } from "@keel-kit/result";
export const sessionResources: readonly string[] = ["browser", ...RESOURCE_TYPES];
export type Answer = Result<unknown, DriveFailure>;
export type Env = Record<string, string>;
export { type Command, driveRoots as roots, many, opt } from "@keel-kit/drive/node";

import type { Command } from "@keel-kit/drive/node";
export const clock: ReturnType<typeof systemClock> = systemClock();
export function failure(
  kind: DriveErrorCode,
  message: string,
  hint = "Check the command and its arguments.",
  tail?: string[],
): Result<never, DriveFailure> {
  return err(DriveFailures.make(kind, message, { hint, ...(tail ? { details: { tail } } : {}) }));
}
export function usage(message: string): Result<never, DriveFailure> {
  return failure("USAGE", message);
}
export function json(v: unknown): Json {
  return JSON.parse(JSON.stringify(v));
}
export function reply(verb: string, r: Answer, name?: string): Envelope {
  return toEnvelope(verb, r, name ? { session: name } : {});
}
export function parse(argv: string[]): Command {
  const end = argv.indexOf("--");
  const options: Record<string, { type: "string" | "boolean"; multiple?: boolean }> = {};
  for (const k of [
    "on",
    "as",
    "preset",
    "extension",
    "switch",
    "attach",
    "profile",
    "serve",
    "url",
    "expect",
    "wait",
    "reason",
    "minutes",
    "device",
    "ttl",
    "timeout",
    "hold",
    "into",
    "since",
    "arg",
    "app",
    "runtime",
    "calibrate-at",
    "ms",
    "press",
    "via",
    "dy",
  ])
    options[k] = {
      type: "string",
      multiple: ["preset", "switch", "extension", "expect", "arg"].includes(k),
    };
  for (const k of [
    "mine",
    "fix",
    "headed",
    "dark",
    "no-fail",
    "allow-remote",
    "replace",
    "keep",
    "shared",
    "reinstall",
    "help",
  ])
    options[k] = { type: "boolean" };
  const { values, positionals } = parseArgs({
    args: end < 0 ? argv : argv.slice(0, end),
    options,
    allowPositionals: true,
    strict: true,
    allowNegative: false,
  });
  return {
    verb: positionals.shift() ?? "",
    args: positionals,
    flags: values,
    extra: end < 0 ? [] : argv.slice(end + 1),
  };
}
