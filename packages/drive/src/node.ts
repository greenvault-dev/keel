/// <reference types="node" />
// Node subpath: the scratch policy on the real filesystem, and reading the machine config.
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { errorCode, isPlainName } from "@keel-kit/base";
import { ensurePrivateDir, type KeelPaths, keelPaths, ownDir } from "@keel-kit/base/paths";
import { type Logger, noopLogger } from "@keel-kit/log";
import { err, ok, type Result } from "@keel-kit/result";
import { type MachineConfig, machineConfigSchema } from "./config.ts";
import type { Artifact } from "./driver.ts";
import { type DriveFailure, DriveFailures } from "./failures.ts";
import { SCRATCH_ENV } from "./model.ts";
import { artifactPath } from "./scratch.ts";

function usage(message: string, hint: string, cause?: unknown): DriveFailure {
  return DriveFailures.make("USAGE", message, { hint }, cause);
}

/**
 * The nearest folder at or above `from` that holds a `.git` entry (a folder, or a worktree's file). The walk
 * looks at `ceiling` itself and stops there; without one it goes up to the filesystem root.
 */
function gitRoot(from: string, ceiling?: string): string | undefined {
  for (let dir = from; ; dir = dirname(dir)) {
    if (existsSync(join(dir, ".git"))) return dir;
    if (dirname(dir) === dir || dir === ceiling) return undefined;
  }
}

export interface ScratchOptions {
  /** The session's name: one segment of letters, digits, '.', '-' and '_'. */
  readonly session: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly paths: KeelPaths;
  /** Where the git root is looked for; default the process's working directory. */
  readonly cwd?: string;
  /**
   * The highest folder the git-root walk looks at; default none, so the walk goes up to the filesystem root.
   * Without a `.git` at or below it, scratch falls back to the cache.
   */
  readonly ceiling?: string;
  readonly logger?: Logger;
}

/**
 * The session's scratch directory, created and returned with symlinks resolved. In order:
 * `$KEEL_DRIVE_SCRATCH` (an absolute path, used as given), else `<git root>/.claude/tmp/drive/<session>/`,
 * else `<cache>/drive/scratch/<session>/`. The last two are created 0700. A relative
 * `KEEL_DRIVE_SCRATCH`, a bad session name or an unusable directory is USAGE.
 */
export function scratchDir(o: ScratchOptions): Result<string, DriveFailure> {
  const logger = o.logger ?? noopLogger;
  if (!isPlainName(o.session, { maxLength: 64 })) {
    return err(
      usage(
        `session name "${o.session}" is not a plain name`,
        "use letters, digits, '.', '-' and '_', at most 64 characters",
      ),
    );
  }
  const fromEnv = o.env[SCRATCH_ENV];
  if (fromEnv !== undefined && fromEnv !== "") {
    if (!isAbsolute(fromEnv)) {
      return err(
        usage(`${SCRATCH_ENV} is not an absolute path`, `set ${SCRATCH_ENV} to an absolute path`),
      );
    }
    try {
      mkdirSync(fromEnv, { recursive: true, mode: 0o700 });
      const dir = realpathSync(fromEnv);
      logger.debug("drive.scratch", { source: "env", dir });
      return ok(dir);
    } catch (e) {
      return err(
        usage(
          `${SCRATCH_ENV} cannot be used as a directory`,
          `point ${SCRATCH_ENV} at a writable directory`,
          e,
        ),
      );
    }
  }
  const root = gitRoot(
    resolve(o.cwd ?? process.cwd()),
    o.ceiling === undefined ? undefined : resolve(o.ceiling),
  );
  const source = root === undefined ? "cache" : "git";
  const dir =
    root === undefined
      ? join(ownDir(o.paths.cache, "drive"), "scratch", o.session)
      : join(root, ".claude", "tmp", "drive", o.session);
  const made = ensurePrivateDir(dir);
  if (!made.ok) {
    return err(
      usage(
        `the scratch directory cannot be created (${made.error.kind})`,
        `set ${SCRATCH_ENV} to a writable directory`,
        made.error,
      ),
    );
  }
  const real = realpathSync(made.value);
  logger.debug("drive.scratch", { source, dir: real });
  return ok(real);
}

/** How many symbolic links one path may pass through, as the kernel allows. */
const MAX_LINKS = 40;

function isSymlink(at: string): boolean {
  try {
    return lstatSync(at).isSymbolicLink();
  } catch (e) {
    if (errorCode(e) === "ENOENT") return false;
    throw e;
  }
}

/** A resolved path, or the fs error that stopped the resolution (not a DriveFailure yet). */
type Resolved = { readonly path: string } | { readonly cause: unknown };

/**
 * Where a write to `path` lands: the deepest existing ancestor with its symlinks resolved, and the rest of the
 * path as written. A dangling symlink on the way is followed to its target, because a write through it creates
 * the target; only a segment that truly does not exist is kept as written. Fails with the fs error as cause
 * (ELOOP past MAX_LINKS hops).
 */
function realOf(path: string): Resolved {
  const rest: string[] = [];
  let hops = 0;
  let at = path;
  for (;;) {
    try {
      return { path: join(realpathSync(at), ...rest.toReversed()) };
    } catch (e) {
      if (errorCode(e) !== "ENOENT" || dirname(at) === at) return { cause: e };
    }
    try {
      if (isSymlink(at)) {
        hops += 1;
        if (hops > MAX_LINKS) return { cause: `more than ${MAX_LINKS} links on the way (ELOOP)` };
        // The link's parent exists (lstat found the link), so it resolves; the target is taken from there.
        at = resolve(realpathSync(dirname(at)), readlinkSync(at));
        continue;
      }
    } catch (e) {
      return { cause: e };
    }
    rest.push(basename(at));
    at = dirname(at);
  }
}

/**
 * The absolute output path for `path` (relative paths are taken inside scratch), refused with USAGE when
 * it would land outside scratch: after `..` and after following symlinks, dangling ones included. Write to
 * the returned path, not to `path`. There is no escape flag.
 */
export function assertInScratch(path: string, scratch: string): Result<string, DriveFailure> {
  let root: string;
  try {
    root = realpathSync(scratch);
  } catch (e) {
    return err(
      usage(
        "the scratch directory does not exist",
        "start the session again to recreate scratch",
        e,
      ),
    );
  }
  const resolved = realOf(resolve(root, path));
  if ("cause" in resolved) {
    return err(
      usage(`output path "${path}" cannot be resolved`, `write under ${root}`, resolved.cause),
    );
  }
  const real = resolved.path;
  const rel = relative(root, real);
  if (rel === "" || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    return err(
      usage(
        `output path "${path}" is outside scratch`,
        `write under ${root}; there is no way around this`,
      ),
    );
  }
  return ok(real);
}

/** Where the machine config lives: `<config>/drive.json`. */
export function machineConfigPath(paths: KeelPaths): string {
  return join(paths.config, "drive.json");
}

/**
 * Reads `<config>/drive.json`. A missing file is an empty config; unreadable JSON or a setting the schema
 * refuses is USAGE naming the file and the first problem. The CLI never writes the file.
 */
export function readMachineConfig(
  paths: KeelPaths,
  o?: { readonly logger?: Logger },
): Result<MachineConfig, DriveFailure> {
  const logger = o?.logger ?? noopLogger;
  const file = machineConfigPath(paths);
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (e) {
    if (errorCode(e) === "ENOENT") {
      logger.debug("drive.config", { source: "none", file });
      return ok({});
    }
    return err(usage(`${file} cannot be read`, "check the file's permissions", e));
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    return err(usage(`${file} is not valid JSON`, `fix ${file}; drive never writes it`, e));
  }
  const parsed = machineConfigSchema.safeParse(raw);
  if (!parsed.success) {
    const [issue] = parsed.error.issues;
    const where =
      issue === undefined || issue.path.length === 0 ? "the top level" : issue.path.join(".");
    return err(
      usage(
        `${file}: ${where}: ${issue?.message ?? "invalid"}`,
        "allowed keys: aliases, signing, runner, harness, simulator, channels, appiumCaps",
      ),
    );
  }
  logger.debug("drive.config", { source: "file", file });
  return ok(parsed.data);
}

export function driveRoots(env: Record<string, string>): {
  paths: ReturnType<typeof keelPaths>;
  stateDir: string;
} {
  const paths = keelPaths(env, { home: env["HOME"] ?? homedir() });
  return { paths, stateDir: join(paths.state, "drive") };
}
export interface Command {
  verb: string;
  args: string[];
  flags: Record<string, string | (string | boolean)[] | boolean | undefined>;
  extra: string[];
}
export function opt(c: Command, key: string): string | undefined {
  const v = c.flags[key];
  return typeof v === "string" ? v : undefined;
}
export function many(c: Command, key: string): string[] {
  const v = c.flags[key];
  return Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
}

/** Device selection shared by the client, the worker and optional adapters. */
export function deviceAlias(command: Command, env: Record<string, string>): string | undefined {
  return opt(command, "device") ?? env["KEEL_DRIVE_DEVICE"];
}
export function deviceId(config: MachineConfig, alias: string | undefined): string | undefined {
  const aliases = config.aliases ?? {};
  return alias && Object.hasOwn(aliases, alias) ? aliases[alias] : undefined;
}

export function destination(
  scratch: string,
  name: string,
  ext: string,
): Result<string, DriveFailure> {
  const p = artifactPath(scratch, name, ext);
  if (!p.ok) return p;
  const safe = assertInScratch(p.value, scratch);
  if (!safe.ok) return safe;
  if (readdirSync(scratch).some((f) => f.toLowerCase() === basename(p.value).toLowerCase()))
    return err(usage("Output already exists", "Use a fresh artifact name."));
  return p;
}
export function artifact(
  path: string,
  kind: Artifact["kind"],
  mime: string,
): Result<Artifact, DriveFailure> {
  try {
    const s = lstatSync(path);
    if (s.isFile() && s.size > 0) return ok({ path, kind, mime, bytes: s.size });
  } catch {}
  return err(
    DriveFailures.make("LAUNCH_FAILED", "Expected output file missing or empty", {
      hint: "Check capture and scratch permissions.",
    }),
  );
}
