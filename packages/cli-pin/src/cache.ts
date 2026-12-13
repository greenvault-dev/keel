// The cache layout and the options every entry point takes.
import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import type { Clock, FetchLike } from "@keel-kit/base";
import { keelPaths, keySegment, ownDir } from "@keel-kit/base/paths";
import type { Logger } from "@keel-kit/log";
import { err, invariant, ok, type Result } from "@keel-kit/result";
import { type PinFailure, PinFailures } from "./failures.ts";
import type { Pin, PlatformPin } from "./pin.ts";
import { currentPlatform, PLATFORMS, type Platform } from "./platform.ts";

/** How installers wait for one another. */
export interface LockOptions {
  /**
   * Where install locks live. Default `<state>/cli-pin/locks` from base/paths: locks are state, never cache.
   * Installers that share a cache root must share this folder to wait for each other; when they do not,
   * they still converge (each stages its own copy and the first rename wins), at the cost of a second download.
   */
  readonly root?: string;
  /** false: give `contended` at once when another installer holds the lock. Default true: wait. */
  readonly wait?: boolean;
  /** How often a waiting installer tries again, in ms. Default file-lock's 250. */
  readonly pollMs?: number;
  /** Ends a wait with `contended`. Bounds only the wait; `CacheOptions.signal` ends the whole install. */
  readonly signal?: AbortSignal;
}

export interface CacheOptions {
  /**
   * The cache root. Default `<cache>/cli-pin` from base/paths. An explicit root outside the keel roots (an
   * image build's `/opt/agent-cli`) is the caller's override. Absolute.
   */
  readonly cacheRoot?: string;
  /** The platform to resolve or install. Default the running host's. */
  readonly platform?: Platform;
  /** Default the platform fetch. Only installs and hashRelease reach the network. */
  readonly fetch?: FetchLike;
  readonly logger?: Logger;
  /** Stamps a quarantined tree, ages install locks and times a stalled download. Default the system clock. */
  readonly clock?: Clock;
  readonly lock?: LockOptions;
  /**
   * Ends an install or a release hash: the lock wait, every request and every body read. An abort after
   * the lock is taken is `install_failed`, and the lock is released.
   */
  readonly signal?: AbortSignal;
  /**
   * A request or body read that delivers nothing for this long ends as `install_failed`, releasing the
   * lock. Default DEFAULT_STALL_MS.
   */
  readonly stallMs?: number;
}

/**
 * 60 s without a byte. An estimate: generous against a slow mirror, short enough that a stalled
 * connection does not hold the install lock for the rest of an image build.
 */
export const DEFAULT_STALL_MS: number = 60_000;

type Env = Readonly<Record<string, string | undefined>>;

/** `<cache>/cli-pin` from base/paths; the process environment and home by default. */
export const defaultCacheRoot = (env: Env = process.env, home: string = homedir()): string =>
  ownDir(keelPaths(env, { home }).cache, "cli-pin");

/** `<state>/cli-pin/locks` from base/paths: locks are state, never cache. */
export const defaultLockRoot = (env: Env = process.env, home: string = homedir()): string =>
  ownDir(ownDir(keelPaths(env, { home }).state, "cli-pin"), "locks");

/** Where one pin's install lives in a cache root. */
export interface Layout {
  readonly cacheRoot: string;
  readonly platform: Platform;
  readonly record: PlatformPin;
  /** `<cacheRoot>/<tool>`: every version of the tool. */
  readonly toolDir: string;
  /** `<cacheRoot>/<tool>/<version>`: the installs of one version, and their stages and quarantined trees. */
  readonly versionDir: string;
  /** `<cacheRoot>/<tool>/<version>/<platform>`: the install, swapped in whole. */
  readonly dir: string;
}

/** The cache root, normalised (no trailing `/`, `//`, `.` or `..` segment) so every spelling lays out alike. */
export function cacheRootOf(o: CacheOptions): string {
  const root = o.cacheRoot ?? defaultCacheRoot();
  invariant(isAbsolute(root), "cli-pin: cacheRoot must be an absolute path");
  return resolve(root);
}

/**
 * The real path of an absolute path: its deepest existing ancestor through realpath, the rest appended.
 * A root that does not exist yet keys like the same root once it does, and a linked root like its target.
 */
export function canonicalPath(path: string): string {
  const rest: string[] = [];
  for (let at = resolve(path); ; at = dirname(at)) {
    try {
      return join(realpathSync.native(at), ...rest.toReversed());
    } catch {
      if (dirname(at) === at) return resolve(path);
      rest.push(basename(at));
    }
  }
}

/** The layout of the pin on the chosen platform, or `unsupported_platform`. */
export function layoutOf(pin: Pin, o: CacheOptions): Result<Layout, PinFailure> {
  const cacheRoot = cacheRootOf(o);
  const platform = o.platform ?? currentPlatform();
  if (platform === undefined) {
    return err(
      PinFailures.make(
        "unsupported_platform",
        `${pin.tool} is not pinned for ${process.platform}-${process.arch}`,
      ),
    );
  }
  // A platform outside PLATFORMS (an untyped caller) or a prototype key is no record either.
  const known = PLATFORMS.some((p) => p === platform);
  if (!known) {
    return err(PinFailures.make("unsupported_platform", `${platform} is not a platform key`));
  }
  const record = Object.hasOwn(pin.platforms, platform) ? pin.platforms[platform] : undefined;
  if (record === undefined) {
    const unverified = pin.unverifiedPlatforms.includes(platform) ? " (listed as unverified)" : "";
    return err(
      PinFailures.make(
        "unsupported_platform",
        `${pin.tool} ${pin.version} has no record for ${platform}${unverified}`,
      ),
    );
  }
  const toolDir = ownDir(cacheRoot, pin.tool);
  const versionDir = join(toolDir, pin.version);
  return ok({ cacheRoot, platform, record, toolDir, versionDir, dir: join(versionDir, platform) });
}

/** The prefix of a stage folder for a platform, inside the version folder. */
export const stagePrefix = (platform: Platform): string => `.stage-${platform}-`;
/** The prefix file-store's quarantine gives a tree moved aside. */
export const corruptPrefix = (platform: Platform): string => `${platform}.corrupt-`;

/**
 * The install lock of one tool, version and platform in one cache root:
 * `<lock root>/<keySegment(real cacheRoot)>/<tool>@<version>@<platform>`. Neither tool nor version holds an
 * `@`. The root is keyed by its real path, so every spelling of one root (a trailing `/`, a link) shares
 * one lock.
 */
export function lockPathOf(
  o: CacheOptions,
  cacheRoot: string,
  tool: string,
  version: string,
  platform: Platform,
): string {
  const root = o.lock?.root ?? defaultLockRoot();
  invariant(isAbsolute(root), "cli-pin: lock.root must be an absolute path");
  return join(root, keySegment(canonicalPath(cacheRoot)), `${tool}@${version}@${platform}`);
}

/** The file-lock options of an install lock, shared by the installer and prune. */
export function lockBaseOf(
  o: CacheOptions,
  path: string,
  label: string,
  logger: Logger,
): { path: string; liveness: { mode: "pid" }; label: string; logger: Logger; clock?: Clock } {
  return {
    path,
    liveness: { mode: "pid" },
    label,
    logger,
    ...(o.clock === undefined ? {} : { clock: o.clock }),
  };
}
