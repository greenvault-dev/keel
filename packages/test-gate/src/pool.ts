// Which lock a run takes: one per repository, shared by every clone and worktree of it on the machine.
import { realpathSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { systemClock } from "@keel-kit/base";
import { keySegment, ownDir } from "@keel-kit/base/paths";
import { boundedExec, type Exec } from "@keel-kit/proc";

/** How long one git call may take before poolKey falls back. An estimate: each call measured under 20 ms. */
const GIT_TIMEOUT_MS = 10_000;

/** How many local remotes poolKey follows (a clone of a clone of ...) before it keys on where it stopped. */
const LOCAL_HOPS_MAX = 8;

/**
 * Variables that point git at another repository than the one at cwd. A gate started from a git hook
 * inherits them, and they would name the hook's repository rather than cwd's.
 */
const GIT_LOCATION_VARS = new Set([
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_COMMON_DIR",
  "GIT_INDEX_FILE",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_CEILING_DIRECTORIES",
  "GIT_DISCOVERY_ACROSS_FILESYSTEM",
]);

/** proc's Exec over process.env without git's location variables. */
function defaultExec(): Exec {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && !GIT_LOCATION_VARS.has(k)) env[k] = v;
  }
  return boundedExec({ clock: systemClock(), env });
}

type Git = (cwd: string, args: readonly string[]) => Promise<string | undefined>;

/** One trimmed line of git's output, or undefined when git is missing, fails, times out or prints nothing. */
function gitOver(exec: Exec): Git {
  return async (cwd, args) => {
    const out = await exec("git", ["-C", cwd, ...args], { timeoutMs: GIT_TIMEOUT_MS });
    if (out.code !== 0) return undefined;
    const line = out.stdout.trim();
    return line === "" ? undefined : line;
  };
}

function real(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/** The absolute, real git common dir of the repository at dir: the same for a checkout and its worktrees. */
async function commonDir(git: Git, dir: string): Promise<string | undefined> {
  const out = await git(dir, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  return out === undefined ? undefined : real(isAbsolute(out) ? out : resolve(dir, out));
}

function trimRepoPath(path: string): string {
  let p = path.replace(/^\/+/, "").replace(/\/+$/, "");
  if (p.endsWith(".git")) p = p.slice(0, -".git".length);
  return p.replace(/\/+$/, "");
}

/** decodeURIComponent, or s as written when it holds a malformed escape: the key only has to be stable. */
function decoded(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

const SCHEME = /^([A-Za-z][A-Za-z0-9+.-]*):\/\//;
// git's scp-like form: host:path, with the colon before any slash; userinfo is removed before matching.
const SCP = /^([^/:]+):(.*)$/;

/**
 * A remote URL as `host/owner/repo`, lower-case, without credentials, port, scheme or `.git`, so that the
 * SSH and HTTPS forms of one remote give one key. undefined for a local path, which the caller resolves.
 * Never throws.
 */
export function remoteKey(url: string): string | undefined {
  const scheme = SCHEME.exec(url);
  if (scheme !== null) {
    if (scheme[1]?.toLowerCase() === "file") return undefined;
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return undefined;
    }
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
    return `${host}/${trimRepoPath(decoded(parsed.pathname))}`.toLowerCase();
  }
  if (url.startsWith("/") || url.startsWith(".")) return undefined;
  // Everything up to the last "@" before the first "/" is userinfo, a password included.
  const slash = url.indexOf("/");
  const head = slash < 0 ? url : url.slice(0, slash);
  const scp = SCP.exec(url.slice(head.lastIndexOf("@") + 1));
  if (scp === null) return undefined;
  return `${scp[1] ?? ""}/${trimRepoPath(scp[2] ?? "")}`.toLowerCase();
}

/** A local remote's path: a `file://` URL or a path, relative ones taken from the checkout's top level. */
async function localRemotePath(git: Git, url: string, cwd: string): Promise<string> {
  if (/^file:\/\//i.test(url)) {
    try {
      return decoded(new URL(url).pathname);
    } catch {
      return url.slice("file://".length);
    }
  }
  if (isAbsolute(url)) return url;
  return resolve((await git(cwd, ["rev-parse", "--show-toplevel"])) ?? cwd, url);
}

export interface PoolKeyOptions {
  /** Runs git. Default: proc's boundedExec over process.env without git's location variables. */
  readonly exec?: Exec;
}

/**
 * The key every clone and worktree of one repository shares. With an `origin` remote (as git resolves it,
 * `insteadOf` applied): its normalized URL (`host/owner/repo`, credentials stripped). A remote on this
 * machine is followed to that repository's own origin, so a clone of a clone keys like the first; a chain
 * that ends without a network remote keys on the real git common dir of its last repository (of a cycle,
 * the smallest). Without a remote: the real path of the git common dir. Outside git: the real path of cwd.
 * Never contains credentials.
 */
export async function poolKey(cwd: string, o?: PoolKeyOptions): Promise<string> {
  const git = gitOver(o?.exec ?? defaultExec());
  const seen: string[] = [];
  let at = real(resolve(cwd));
  for (;;) {
    const [origin, common] = await Promise.all([
      git(at, ["remote", "get-url", "origin"]),
      commonDir(git, at),
    ]);
    const remote = origin === undefined ? undefined : remoteKey(origin);
    if (remote !== undefined) return remote;
    const here = common ?? at;
    const loop = seen.indexOf(here);
    if (loop >= 0) return seen.slice(loop).toSorted()[0] ?? here;
    seen.push(here);
    if (origin === undefined || common === undefined || seen.length > LOCAL_HOPS_MAX) return here;
    at = real(await localRemotePath(git, origin, at));
  }
}

/** The lock of a pool: `<state>/test-gate/<pool as one file-name segment>.lock`. */
export function gateLockPath(paths: { readonly state: string }, pool: string): string {
  return join(ownDir(paths.state, "test-gate"), `${keySegment(pool)}.lock`);
}
