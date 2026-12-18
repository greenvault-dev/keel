/// <reference types="node" />
// keel-pin ensure|verify|path|prune|hash --from <backend package> [options]
// The pin operations for an image build or a pin bump. Exit codes: 0 done, 1 a pin failure, 2 usage, or a
// pin file that is missing or malformed.

import { realpathSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { errorCode, type FetchLike } from "@keel-kit/base";
import { ignoredPathVariables } from "@keel-kit/base/paths";
import { assertNever, isInvariantError } from "@keel-kit/result";
import {
  type CacheOptions,
  DEFAULT_STALL_MS,
  defaultCacheRoot,
  defaultLockRoot,
} from "../cache.ts";
import type { PinFailure } from "../failures.ts";
import { ensurePinned, installPinned } from "../install.ts";
import { isExactVersion, type Pin, type PinRef, parseSpec, readPin } from "../pin.ts";
import { PLATFORMS, type Platform } from "../platform.ts";
import { prunePins } from "../prune.ts";
import { hashRelease, type PlatformTarget } from "../release.ts";
import { resolvePinned, verifyArtifacts } from "../resolve.ts";

export const USAGE: string = `usage: keel-pin ensure|verify|path|prune|hash --from <backend> [options]
  --version  print the installed cli-pin package version
  ensure     install the pinned CLI when it is missing, then print its path (--force replaces a mismatch)
  verify     hash every installed file and the backend's artifacts against the pin
  path       print the installed binary's path; no network
  prune      remove the versions no given pin keeps (--from may repeat; nothing is removed unless all resolve)
  hash       fetch the release and print the pin with new records (--version x.y.z bumps it); writes nothing
  --from <backend>    a package name resolved from the working folder, or a path to its folder or pin.json
  --cache <dir>       not hash: the cache root (default <cache>/cli-pin)
  --platform <p>      not hash: ${PLATFORMS.join(", ")} (default this host)
  --force             ensure only: quarantine a mismatched install and install again
  --no-wait           ensure only: fail as contended at once when another installer holds the lock
  --wait-ms <n>       ensure only: wait at most n ms for another installer's lock, then fail as contended
  --stall-ms <n>      ensure and hash: end a download that delivers nothing for n ms (default ${String(DEFAULT_STALL_MS)})
  --version <x.y.z>   hash only: the release to hash; the printed pin drops the old upstream
  --add <p>=<spec>,<entry>  hash only, repeatable: also hash platform p from that npm spec and entry
  --upstream-tag <t>, --upstream-commit <c>  hash only: the upstream of the printed pin
exit codes: 0 done, 1 the pin failed (missing, mismatch, unsupported platform, install failed, contended), 2 usage`;

/** The line a usage error ends with. */
export const USAGE_HINT = "run keel-pin --help for the commands and options";

export const COMMANDS = ["ensure", "verify", "path", "prune", "hash"] as const;
export type Command = (typeof COMMANDS)[number];

export const EXIT: { readonly ok: 0; readonly failed: 1; readonly usage: 2 } = {
  ok: 0,
  failed: 1,
  usage: 2,
};

export interface CliIo {
  readonly cwd: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  /** Default the platform fetch. */
  readonly fetch?: FetchLike;
  out(text: string): void;
  err(text: string): void;
}

interface Args {
  readonly command: Command;
  readonly from: readonly string[];
  readonly cache?: string;
  readonly platform?: Platform;
  readonly force: boolean;
  readonly noWait: boolean;
  readonly waitMs?: number;
  readonly stallMs?: number;
  readonly version?: string;
  readonly add: Readonly<Partial<Record<Platform, PlatformTarget>>>;
  readonly upstream: { tag?: string; commit?: string };
}

/** The commands each option applies to; any other use is a usage error, never silently ignored. */
const APPLIES: Readonly<Record<string, readonly Command[]>> = {
  "--cache": ["ensure", "verify", "path", "prune"],
  "--platform": ["ensure", "verify", "path", "prune"],
  "--force": ["ensure"],
  "--no-wait": ["ensure"],
  "--wait-ms": ["ensure"],
  "--stall-ms": ["ensure", "hash"],
  "--version": ["hash"],
  "--add": ["hash"],
  "--upstream-tag": ["hash"],
  "--upstream-commit": ["hash"],
};

/** `<platform>=<spec>,<entry>`; npm names hold no `,`, so the first one ends the spec. */
function parseAdd(value: string): [Platform, PlatformTarget] | string {
  const eq = value.indexOf("=");
  const comma = value.indexOf(",", eq);
  if (eq <= 0 || comma < 0) return `--add needs <platform>=<spec>,<entry>, not ${value}`;
  const platform = value.slice(0, eq);
  const spec = value.slice(eq + 1, comma);
  const entry = value.slice(comma + 1);
  if (!isPlatform(platform)) return `unknown platform ${platform}`;
  if (parseSpec(spec) === undefined) return `--add needs an exact npm spec, not ${spec}`;
  if (entry === "") return "--add needs an entry";
  return [platform, { spec, entry }];
}

const isCommand = (v: string | undefined): v is Command => COMMANDS.some((c) => c === v);
const isPlatform = (v: string): v is Platform => PLATFORMS.some((p) => p === v);

/** The arguments, or the reason they are not usable. */
function parseArgs(argv: readonly string[]): Args | string {
  const [command, ...rest] = argv;
  if (!isCommand(command)) return `unknown command ${JSON.stringify(command ?? "")}`;
  const from: string[] = [];
  let cache: string | undefined;
  let platform: Platform | undefined;
  let force = false;
  let noWait = false;
  let waitMs: number | undefined;
  let stallMs: number | undefined;
  let version: string | undefined;
  const add: Partial<Record<Platform, PlatformTarget>> = {};
  const upstream: { tag?: string; commit?: string } = {};
  for (let i = 0; i < rest.length; i++) {
    const flag = rest[i] ?? "";
    const applies = APPLIES[flag];
    if (applies !== undefined && !applies.includes(command)) {
      return `${flag} applies to ${applies.join(", ")} only`;
    }
    if (flag === "--force" || flag === "--no-wait") {
      if (flag === "--force") force = true;
      else noWait = true;
      continue;
    }
    const value = rest[i + 1];
    if (value === undefined || value.startsWith("--")) return `${flag} needs a value`;
    i += 1;
    if (flag === "--from") from.push(value);
    else if (flag === "--cache") cache = value;
    else if (flag === "--platform") {
      if (!isPlatform(value)) return `unknown platform ${value}`;
      platform = value;
    } else if (flag === "--wait-ms") {
      if (!/^\d+$/.test(value)) return `--wait-ms needs a whole number of ms, not ${value}`;
      waitMs = Number(value);
    } else if (flag === "--stall-ms") {
      if (!/^[1-9]\d*$/.test(value))
        return `--stall-ms needs a whole number of ms above 0, not ${value}`;
      stallMs = Number(value);
    } else if (flag === "--version") {
      if (!isExactVersion(value)) return `--version needs x.y.z, not ${value}`;
      version = value;
    } else if (flag === "--add") {
      const parsed = parseAdd(value);
      if (typeof parsed === "string") return parsed;
      add[parsed[0]] = parsed[1];
    } else if (flag === "--upstream-tag") upstream.tag = value;
    else if (flag === "--upstream-commit") upstream.commit = value;
    else return `unknown option ${flag}`;
  }
  if (from.length === 0) return "--from is required";
  if (from.length > 1 && command !== "prune") return "--from is given once, except for prune";
  if (noWait && waitMs !== undefined) return "--no-wait and --wait-ms exclude each other";
  return {
    command,
    from,
    force,
    noWait,
    add,
    upstream,
    ...(cache === undefined ? {} : { cache }),
    ...(platform === undefined ? {} : { platform }),
    ...(waitMs === undefined ? {} : { waitMs }),
    ...(stallMs === undefined ? {} : { stallMs }),
    ...(version === undefined ? {} : { version }),
  };
}

/** A file's stat, undefined when absent; any other error is the reason the path cannot be used. */
function statOf(path: string): ReturnType<typeof statSync> | string {
  try {
    return statSync(path, { throwIfNoEntry: false });
  } catch (e) {
    return `cannot read ${path} (${errorCode(e) ?? "unknown"})`;
  }
}

/** An npm package name: `name` or `@scope/name`, each part one plain path segment. */
const PACKAGE_NAME = /^(?:@[^/@\\.][^/\\]*\/)?[^/@\\.][^/\\]*$/;

/**
 * The real folder of an installed package, found the way Node finds a bare specifier: the package's folder
 * in each node_modules from cwd upwards. Its exports map is not consulted, so a package that does not
 * export `./package.json` (or exports nothing) is found as well.
 */
function packageFolderOf(name: string, cwd: string): string | { readonly reason: string } {
  if (!PACKAGE_NAME.test(name)) {
    return {
      reason: `--from ${name} is neither a package name nor a path (start a path with ./ or /)`,
    };
  }
  const roots = createRequire(join(cwd, "noop.js")).resolve.paths(name) ?? [];
  for (const root of roots) {
    const folder = join(root, name);
    const stat = statOf(join(folder, "package.json"));
    if (typeof stat === "string") return { reason: stat };
    if (stat?.isFile() === true) return realpathSync(folder);
  }
  return { reason: `the package ${name} is not installed in any node_modules from ${cwd} upwards` };
}

/** The pin file of a backend: a path (to its folder or its pin.json), or a package name from cwd. */
function pinRefOf(from: string, cwd: string): PinRef | string {
  let file: string;
  if (from.startsWith(".") || isAbsolute(from)) {
    const path = resolve(cwd, from);
    const stat = statOf(path);
    if (typeof stat === "string") return stat;
    file = stat?.isDirectory() === true ? join(path, "pin.json") : path;
  } else {
    const folder = packageFolderOf(from, cwd);
    if (typeof folder !== "string") return folder.reason;
    file = join(folder, "pin.json");
  }
  const stat = statOf(file);
  if (typeof stat === "string") return stat;
  if (stat?.isFile() !== true) {
    return `no pin file at ${file}; a backend package lists pin.json in its package.json \`files\``;
  }
  return { pinFile: pathToFileURL(file) };
}

const describe = (f: PinFailure): string => `${f.kind}: ${f.message}`;

/**
 * The pin hash prints: the new records at the new version. A bumped pin keeps the old upstream only when
 * told to: the old tag and commit belong to the old release.
 */
function bumped(pin: Pin, args: Args, platforms: Pin["platforms"], io: CliIo): Pin {
  const version = args.version ?? pin.version;
  const moved = version !== pin.version;
  const given = Object.keys(args.upstream).length > 0;
  const upstream = given ? args.upstream : moved ? undefined : pin.upstream;
  if (moved && !given && pin.upstream !== undefined) {
    io.err("keel-pin: the old upstream is dropped; pass --upstream-tag and --upstream-commit\n");
  }
  if (moved && Object.keys(pin.artifacts).length > 0) {
    io.err("keel-pin: artifacts keep their old hashes; recompute them for the new release\n");
  }
  const { upstream: _old, ...rest } = pin;
  return {
    ...rest,
    version,
    ...(upstream === undefined ? {} : { upstream }),
    platforms,
  };
}

async function run(args: Args, refs: readonly PinRef[], io: CliIo): Promise<number> {
  const home = io.env["HOME"] ?? homedir();
  // base/paths reads these only when absolute; a relative one is ignored, which a person should hear.
  for (const { name, value } of ignoredPathVariables(io.env, ["cache", "state"])) {
    io.err(`keel-pin: ${name}=${value} is ignored: it is read only when absolute\n`);
  }
  const o: CacheOptions = {
    cacheRoot:
      args.cache === undefined ? defaultCacheRoot(io.env, home) : resolve(io.cwd, args.cache),
    lock: {
      root: defaultLockRoot(io.env, home),
      ...(args.noWait ? { wait: false } : {}),
      ...(args.waitMs === undefined ? {} : { signal: AbortSignal.timeout(args.waitMs) }),
    },
    ...(args.platform === undefined ? {} : { platform: args.platform }),
    ...(io.fetch === undefined ? {} : { fetch: io.fetch }),
    ...(args.stallMs === undefined ? {} : { stallMs: args.stallMs }),
  };
  const [ref] = refs;
  if (ref === undefined) return EXIT.usage;
  const fail = (f: PinFailure): number => {
    io.err(`keel-pin: ${describe(f)}\n`);
    return EXIT.failed;
  };
  switch (args.command) {
    case "ensure": {
      const r = args.force
        ? await installPinned(ref, { ...o, force: true })
        : await ensurePinned(ref, o);
      if (!r.ok) return fail(r.error);
      io.out(`${r.value.bin}\n`);
      return EXIT.ok;
    }
    case "path": {
      const r = resolvePinned(ref, o);
      if (!r.ok) return fail(r.error);
      io.out(`${r.value.bin}\n`);
      return EXIT.ok;
    }
    case "verify": {
      const r = resolvePinned(ref, o);
      if (!r.ok) return fail(r.error);
      const artifacts = verifyArtifacts(ref, new URL(".", ref.pinFile));
      if (!artifacts.ok) return fail(artifacts.error);
      io.out(`ok ${r.value.bin}\n`);
      return EXIT.ok;
    }
    case "prune": {
      const r = await prunePins({ ...o, pins: refs });
      if (!r.ok) return fail(r.error);
      for (const path of r.value.removed) io.out(`removed ${path}\n`);
      for (const path of r.value.skipped) {
        io.out(`skipped ${path} (an installer holds its lock; prune again later)\n`);
      }
      return EXIT.ok;
    }
    case "hash": {
      const pin = readPin(ref);
      const r = await hashRelease({
        ref,
        add: args.add,
        ...(args.version === undefined ? {} : { version: args.version }),
        ...(io.fetch === undefined ? {} : { fetch: io.fetch }),
        ...(args.stallMs === undefined ? {} : { stallMs: args.stallMs }),
      });
      if (!r.ok) return fail(r.error);
      const added = new Set(Object.keys(args.add));
      const next = bumped(pin, args, r.value, io);
      const out = {
        ...next,
        unverifiedPlatforms: next.unverifiedPlatforms.filter((p) => !added.has(p)),
      };
      io.out(`${JSON.stringify(out, null, 2)}\n`);
      return EXIT.ok;
    }
    default:
      return assertNever(args.command, "keel-pin command");
  }
}

export async function main(argv: readonly string[], io: CliIo): Promise<number> {
  const plain = argv.filter((a) => a !== "--");
  if (plain[0] === "--help" || plain[0] === "-h") {
    io.out(`${USAGE}\n`);
    return EXIT.ok;
  }
  const args = parseArgs(plain);
  if (typeof args === "string") {
    // The reason alone, so it stays the last line of a build log; the usage is one --help away.
    io.err(`keel-pin: ${args}\n${USAGE_HINT}\n`);
    return EXIT.usage;
  }
  const refs: PinRef[] = [];
  for (const from of args.from) {
    const ref = pinRefOf(from, io.cwd);
    if (typeof ref === "string") {
      io.err(`keel-pin: ${ref}\n`);
      return EXIT.usage;
    }
    refs.push(ref);
  }
  try {
    return await run(args, refs, io);
  } catch (thrown) {
    // A malformed pin file is a packaging bug: name it and stop.
    if (isInvariantError(thrown)) {
      io.err(`keel-pin: ${thrown.message}\n`);
      return EXIT.usage;
    }
    throw thrown;
  }
}
