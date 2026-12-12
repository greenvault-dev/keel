// Every git read of the package: file listings, blobs and commit messages. git runs without the terms variable in
// its environment and with its standard error discarded, because it can echo paths and revisions. Each function
// throws when git fails; the callers turn that into a failed scan. Part of the dependency-free leak layer.
import { execFileSync } from "node:child_process";
import { LEAK_TERMS_ENV } from "./terms.ts";

export type GitEnv = Readonly<Record<string, string | undefined>>;

/** Runs git in `root`. `env` defaults to the process environment; the terms variable is always removed. */
export function git(
  root: string,
  args: readonly string[],
  o?: { readonly input?: Uint8Array; readonly env?: GitEnv },
): Buffer {
  const env = Object.fromEntries(
    Object.entries(o?.env ?? process.env).filter(([name]) => name !== LEAK_TERMS_ENV),
  );
  return execFileSync("git", ["-C", root, ...args], {
    maxBuffer: 1 << 30,
    env,
    stdio: [o?.input === undefined ? "ignore" : "pipe", "pipe", "ignore"],
    ...(o?.input === undefined ? {} : { input: o.input }),
  });
}

/** One tracked entry: its mode, path and object id. Mode 160000 is a submodule. */
export interface TrackedEntry {
  readonly mode: string;
  readonly path: string;
  readonly oid: string;
}

export const SUBMODULE_MODE = "160000";

// "<mode> <oid> <stage>\t<path>" from ls-files -s, or "<mode> <type> <oid>\t<path>" from ls-tree.
function parseEntries(listing: Buffer, oidField: number): TrackedEntry[] {
  const entries: TrackedEntry[] = [];
  for (const record of listing.toString("utf8").split("\0")) {
    if (record === "") continue;
    const tab = record.indexOf("\t");
    const fields = record.slice(0, tab).split(" ");
    entries.push({
      mode: fields[0] ?? "",
      oid: fields[oidField] ?? "",
      path: record.slice(tab + 1),
    });
  }
  return entries;
}

/**
 * The tracked files: of the index (`git ls-files -s`, one row per path during a conflict), or of a commit's tree
 * (`git ls-tree -r --full-tree <rev>`) when `rev` is given. Their order is the order of `git ls-files`.
 */
export function listTracked(root: string, rev?: string): TrackedEntry[] {
  if (rev !== undefined) {
    if (rev.startsWith("-")) throw new Error("not a revision");
    return parseEntries(git(root, ["ls-tree", "-r", "-z", "--full-tree", rev, "--"]), 2);
  }
  return parseEntries(git(root, ["ls-files", "-s", "-z"]), 1).filter(
    (entry, index, all) => index === 0 || all[index - 1]?.path !== entry.path,
  );
}

/**
 * Tracked and untracked paths that are not ignored (`git ls-files -co --exclude-standard`), in git's order. Nested
 * repositories and worktrees appear as directories ending in "/".
 */
export function listWorkingPaths(root: string): string[] {
  const paths = git(root, ["ls-files", "-co", "--exclude-standard", "-z"])
    .toString("utf8")
    .split("\0");
  if (paths.at(-1) === "") paths.pop();
  return paths;
}

/** Reads blobs in one `git cat-file --batch` call: "<oid> blob <size>\n<bytes>\n" per object. */
export function readBlobs(root: string, oids: readonly string[]): Map<string, Uint8Array> {
  const blobs = new Map<string, Uint8Array>();
  if (oids.length === 0) return blobs;
  const out = git(root, ["cat-file", "--batch"], {
    input: new TextEncoder().encode(`${oids.join("\n")}\n`),
  });
  let offset = 0;
  for (const oid of oids) {
    const newline = out.indexOf(10, offset);
    if (newline < 0) throw new Error("cat-file output ended early");
    const size = Number(out.subarray(offset, newline).toString("latin1").split(" ")[2]);
    if (!Number.isInteger(size)) throw new Error("cat-file header unreadable");
    blobs.set(oid, out.subarray(newline + 1, newline + 1 + size));
    offset = newline + 1 + size + 1;
  }
  return blobs;
}

/** Which commits' messages to read: a revision range, or the commits reachable from a revision and on no remote. */
export type CommitSelection =
  | { readonly kind: "range"; readonly range: string }
  | { readonly kind: "since-remotes"; readonly rev: string };

export interface CommitMessage {
  /** The abbreviated commit id. */
  readonly sha: string;
  readonly message: string;
}

/** The messages of the selected commits, newest first. A selection that starts with "-" is refused. */
export function commitMessages(
  root: string,
  selection: CommitSelection,
  env?: GitEnv,
): CommitMessage[] {
  const rev = selection.kind === "range" ? selection.range : selection.rev;
  if (rev.startsWith("-")) throw new Error("not a revision");
  const args = selection.kind === "range" ? [rev] : [rev, "--not", "--remotes"];
  const log = git(
    root,
    ["log", "--format=%h%x00%B%x01", ...args, "--"],
    env === undefined ? {} : { env },
  ).toString("utf8");
  const out: CommitMessage[] = [];
  for (const record of log.split("\x01")) {
    const [sha, message] = record.replace(/^\n/, "").split("\0");
    if (sha !== undefined && sha !== "" && message !== undefined) out.push({ sha, message });
  }
  return out;
}
