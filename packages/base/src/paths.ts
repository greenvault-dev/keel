/// <reference types="node" />
// Node subpath: the machine paths every keel package writes under.
import { createHash } from "node:crypto";
import { chmodSync, lstatSync, mkdirSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import {
  defineFailures,
  err,
  type FailureOf,
  type Failures,
  invariant,
  ok,
  type Result,
} from "@keel-kit/result";
import { z } from "zod";
import { errorCode } from "./error-code.ts";

export interface KeelPaths {
  /** Settings a person edits. */
  readonly config: string;
  /** Credentials, sessions, locks and leases: never under cache. */
  readonly state: string;
  /** What may be deleted at any time. */
  readonly cache: string;
}

/** An env value counts only when it is an absolute path; empty and relative values are ignored, as XDG says. */
function fromEnv(
  env: Readonly<Record<string, string | undefined>>,
  name: string,
): string | undefined {
  const value = env[name];
  return value !== undefined && value !== "" && isAbsolute(value) ? value : undefined;
}

/**
 * Resolves the three keel roots, each in order: `$KEEL_<ROOT>_HOME`, then `$XDG_<ROOT>_HOME/keel`, then the
 * XDG default under home (`~/.config/keel`, `~/.local/state/keel`, `~/.cache/keel`). Pure: env and home
 * come in.
 */
export function keelPaths(
  env: Readonly<Record<string, string | undefined>>,
  o: { readonly home: string },
): KeelPaths {
  invariant(isAbsolute(o.home), "keelPaths needs an absolute home directory");
  const root = (r: keyof KeelPaths): string => {
    const { keel, xdg, fallback } = ROOT_VARIABLES[r];
    const own = fromEnv(env, keel);
    if (own !== undefined) return own;
    const base = fromEnv(env, xdg);
    return base !== undefined ? join(base, "keel") : join(o.home, ...fallback, "keel");
  };
  return { config: root("config"), state: root("state"), cache: root("cache") };
}

/** The variables keelPaths reads for each root, in its order, and the default under home. */
const ROOT_VARIABLES: Readonly<
  Record<keyof KeelPaths, { keel: string; xdg: string; fallback: readonly string[] }>
> = Object.freeze({
  config: { keel: "KEEL_CONFIG_HOME", xdg: "XDG_CONFIG_HOME", fallback: [".config"] },
  state: { keel: "KEEL_STATE_HOME", xdg: "XDG_STATE_HOME", fallback: [".local", "state"] },
  cache: { keel: "KEEL_CACHE_HOME", xdg: "XDG_CACHE_HOME", fallback: [".cache"] },
});

/**
 * The variables keelPaths would read for `roots` (all three by default) that are set but ignored because
 * they are not absolute, in keelPaths' order, so a CLI can tell a person why their setting had no effect.
 */
export function ignoredPathVariables(
  env: Readonly<Record<string, string | undefined>>,
  roots: readonly (keyof KeelPaths)[] = ["config", "state", "cache"],
): readonly { name: string; value: string }[] {
  const out: { name: string; value: string }[] = [];
  for (const r of roots) {
    for (const name of [ROOT_VARIABLES[r].keel, ROOT_VARIABLES[r].xdg]) {
      const value = env[name];
      if (value !== undefined && value !== "" && fromEnv(env, name) === undefined) {
        out.push({ name, value });
      }
    }
  }
  return out;
}

const NAME = /^[a-z0-9][a-z0-9._-]*$/;

/** The one directory a package or CLI owns under a root: `<root>/<name>`. name is a single lower-case segment. */
export function ownDir(root: string, name: string): string {
  invariant(
    NAME.test(name) && name !== "." && name !== "..",
    "ownDir needs a single lower-case path segment",
  );
  return join(root, name);
}

const KEPT = /^[a-z0-9.-]$/;
const KEY_SEGMENT_MAX = 64;

/** `_` and two lower-case hex digits per UTF-8 byte. */
function escapeChar(c: string): string {
  let out = "";
  for (const byte of new TextEncoder().encode(c)) out += `_${byte.toString(16).padStart(2, "0")}`;
  return out;
}

/**
 * One safe file-name segment for an arbitrary key (a pool key, a device id, a session name), so the key can
 * name a file or directory under a root. Lower-case letters, digits, '.' and '-' are kept; every other
 * character, upper-case letters and '_' included, becomes `_` and two hex digits per UTF-8 byte, and so do a
 * leading '.' or '-'. Distinct keys give distinct segments, also on a file system that ignores case. The
 * empty key is `_`. A segment longer than 64 characters keeps its first part (at most 64 characters, cut
 * between escapes) and ends in `_h` and 32 hex digits of the key's SHA-256; `_h` never occurs otherwise.
 * Pure and deterministic: the same key always gives the same segment.
 */
export function keySegment(key: string): string {
  if (key === "") return "_";
  const parts: string[] = [];
  let i = 0;
  for (const c of key) {
    parts.push(KEPT.test(c) && !(i === 0 && (c === "." || c === "-")) ? c : escapeChar(c));
    i += 1;
  }
  const whole = parts.join("");
  if (whole.length <= KEY_SEGMENT_MAX) return whole;
  let head = "";
  for (const part of parts) {
    if (head.length + part.length > KEY_SEGMENT_MAX) break;
    head += part;
  }
  const hash = createHash("sha256").update(key, "utf8").digest("hex").slice(0, 32);
  return `${head}_h${hash}`;
}

export const PATH_ERRNOS = [
  "EACCES",
  "EPERM",
  "EROFS",
  "ENOSPC",
  "ENOTDIR",
  "EIO",
  "other",
] as const;
export type PathErrno = (typeof PATH_ERRNOS)[number];

/** Why an existing directory is not this user's own: a symbolic link, or a directory another user owns. */
export const NOT_OWNED_REASONS = ["symlink", "foreign_owner"] as const;
export type NotOwnedReason = (typeof NOT_OWNED_REASONS)[number];

export const PathFailures: Failures<{
  not_directory: { path: string };
  not_owned: { path: string; reason: NotOwnedReason };
  unusable: { path: string; errno: PathErrno };
}> = defineFailures({
  not_directory: z.object({ path: z.string() }),
  not_owned: z.object({ path: z.string(), reason: z.enum(NOT_OWNED_REASONS) }),
  unusable: z.object({ path: z.string(), errno: z.enum(PATH_ERRNOS) }),
});
export type PathFailure = FailureOf<typeof PathFailures>;

/** Maps a thrown platform error onto the closed PathErrno set by its code; anything else is `other`. */
export function pathErrno(thrown: unknown): PathErrno {
  const code = errorCode(thrown);
  return PATH_ERRNOS.find((known) => known === code) ?? "other";
}

/**
 * Creates path and its missing parents with mode 0700, and narrows an existing directory of this user's to
 * 0700. Safe for a path in a shared folder such as /tmp, where another user may create it first: the last
 * segment is read without following a link, and a symbolic link or a directory another user owns is
 * `not_owned` and is never changed. `not_directory` when path exists as something else; `unusable` with a
 * PathErrno when it cannot be created or narrowed.
 */
export function ensurePrivateDir(path: string): Result<string, PathFailure> {
  invariant(isAbsolute(path), "ensurePrivateDir needs an absolute path");
  try {
    mkdirSync(path, { recursive: true, mode: 0o700 });
    const stat = lstatSync(path);
    if (stat.isSymbolicLink()) {
      return err(
        PathFailures.make("not_owned", "the path is a symbolic link", { path, reason: "symlink" }),
      );
    }
    if (!stat.isDirectory()) {
      return err(
        PathFailures.make("not_directory", "the path exists and is not a directory", { path }),
      );
    }
    const uid = process.getuid?.();
    if (uid !== undefined && stat.uid !== uid) {
      return err(
        PathFailures.make("not_owned", "another user owns the directory", {
          path,
          reason: "foreign_owner",
        }),
      );
    }
    if ((stat.mode & 0o777) !== 0o700) chmodSync(path, 0o700);
    return ok(path);
  } catch (e) {
    if (errorCode(e) === "EEXIST") {
      return err(
        PathFailures.make("not_directory", "the path exists and is not a directory", { path }, e),
      );
    }
    return err(
      PathFailures.make(
        "unusable",
        "the directory cannot be created or made private",
        { path, errno: pathErrno(e) },
        e,
      ),
    );
  }
}
