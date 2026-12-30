// The files a run takes along: one git bundle of three commits without history. `base` is where the branch
// left the default branch, `head` the last commit and `tree` the files as they are now, uncommitted and
// untracked ones included. Ignored files stay behind, and so do untracked files that look like secrets.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { basename, join, relative } from "node:path";
import type { Exec, ExecOutput } from "@keel-kit/proc";
import { err, ok, type Result } from "@keel-kit/result";
import { type BurstFailure, BurstFailures } from "./failures.ts";

export interface Snapshot {
  /** The bundle's path. */
  readonly bundle: string;
  /** The checkout's folder name. */
  readonly name: string;
  /** Where in the checkout the caller stood; "" at its top. */
  readonly subdir: string;
  readonly branch: string;
  /** The default branch, when the bundle holds a base: `main`. */
  readonly base: string | undefined;
  /** Untracked files left behind because they look like secrets. */
  readonly withheld: readonly string[];
}

export interface SnapshotOptions {
  readonly cwd: string;
  /** An empty private folder; the caller removes it. */
  readonly dir: string;
  readonly exec: Exec;
}

const ENV_FILE = /^\.env(\..+)?$/;
const ENV_TEMPLATE = /\.(example|sample|template|dist)$/;
const KEY_FILE = /(^id_(rsa|ecdsa|ed25519)$)|(\.(pem|key|p8|p12|pfx)$)/;

/** True for an untracked file that a run must not take along. */
export function looksSecret(path: string): boolean {
  const name = basename(path);
  return (ENV_FILE.test(name) && !ENV_TEMPLATE.test(name)) || KEY_FILE.test(name);
}

const WHO = {
  GIT_AUTHOR_NAME: "keel-burst",
  GIT_AUTHOR_EMAIL: "keel-burst@localhost",
  GIT_COMMITTER_NAME: "keel-burst",
  GIT_COMMITTER_EMAIL: "keel-burst@localhost",
};
const GIT_TIMEOUT_MS = 300_000;

class GitError extends Error {}

export async function takeSnapshot(o: SnapshotOptions): Promise<Result<Snapshot, BurstFailure>> {
  const git = async (
    cwd: string,
    args: readonly string[],
    env?: Record<string, string>,
  ): Promise<ExecOutput> =>
    o.exec("git", args, { cwd, timeoutMs: GIT_TIMEOUT_MS, ...(env === undefined ? {} : { env }) });
  const must = async (
    cwd: string,
    args: readonly string[],
    env?: Record<string, string>,
  ): Promise<string> => {
    const r = await git(cwd, args, env);
    if (r.code !== 0) throw new GitError(`git ${args[0] ?? ""}: ${r.stderr.trim()}`);
    return r.stdout.trimEnd();
  };
  const list = async (cwd: string, args: readonly string[]): Promise<string[]> =>
    (await must(cwd, args)).split("\0").filter((p) => p !== "");
  try {
    const [top = "", objects = ""] = (
      await must(o.cwd, [
        "rev-parse",
        "--path-format=absolute",
        "--show-toplevel",
        "--git-path",
        "objects",
      ])
    ).split("\n");
    const head = await must(top, ["rev-parse", "HEAD"]);
    const branch = await git(top, ["symbolic-ref", "--short", "-q", "HEAD"]);
    const base = await findBase(git, top, head);

    // A scratch repository borrows the checkout's objects, so the checkout itself is never written to.
    const scratch = join(o.dir, "scratch.git");
    await must(o.dir, ["init", "-q", "--bare", scratch]);
    mkdirSync(join(scratch, "objects", "info"), { recursive: true });
    writeFileSync(join(scratch, "objects", "info", "alternates"), `${objects}\n`);
    const env = {
      ...WHO,
      GIT_DIR: scratch,
      GIT_WORK_TREE: top,
      GIT_LITERAL_PATHSPECS: "1",
      GIT_OPTIONAL_LOCKS: "0",
    };

    const untracked = await list(top, ["ls-files", "-o", "--exclude-standard", "-z"]);
    const staged = await list(top, [
      "diff",
      "--cached",
      "--name-only",
      "--no-renames",
      "--diff-filter=A",
      "-z",
      "HEAD",
    ]);
    const withheld = untracked.filter(looksSecret);
    // A path with a trailing slash is another repository inside this one.
    const added = [
      ...untracked.filter((p) => !looksSecret(p) && !p.endsWith("/")),
      ...staged,
    ].filter((p) => existsSync(join(top, p)));
    await must(top, ["read-tree", head], env);
    await must(top, ["add", "-u"], env);
    if (added.length > 0) {
      const paths = join(o.dir, "added");
      writeFileSync(paths, `${added.join("\0")}\0`);
      await must(top, ["add", `--pathspec-from-file=${paths}`, "--pathspec-file-nul"], env);
    }
    const tree = await must(top, ["write-tree"], env);

    const refs = ["refs/burst/head", "refs/burst/tree"];
    const commit = async (of: string, parent?: string): Promise<string> =>
      must(
        top,
        ["commit-tree", of, "-m", "burst", ...(parent === undefined ? [] : ["-p", parent])],
        env,
      );
    let parent: string | undefined;
    if (base !== undefined) {
      parent = await commit(`${base.commit}^{tree}`);
      await must(top, ["update-ref", "refs/burst/base", parent], env);
      refs.unshift("refs/burst/base");
    }
    const tip = await commit(`${head}^{tree}`, parent);
    await must(top, ["update-ref", "refs/burst/head", tip], env);
    await must(top, ["update-ref", "refs/burst/tree", await commit(tree, tip)], env);
    const bundle = join(o.dir, "files.bundle");
    await must(top, ["bundle", "create", "-q", bundle, ...refs], env);
    return ok({
      bundle,
      name: basename(top),
      subdir: relative(
        top,
        await must(o.cwd, ["rev-parse", "--path-format=absolute", "--show-prefix"]).then((p) =>
          join(top, p),
        ),
      ),
      branch: branch.code === 0 ? branch.stdout.trim() : "burst",
      base: base?.name,
      withheld,
    });
  } catch (e) {
    if (!(e instanceof GitError)) throw e;
    return err(BurstFailures.make("step_failed", e.message, { step: "snapshot" }, e));
  }
}

/** Where HEAD left origin's default branch; undefined without one. */
async function findBase(
  git: (cwd: string, args: readonly string[]) => Promise<ExecOutput>,
  top: string,
  head: string,
): Promise<{ readonly name: string; readonly commit: string } | undefined> {
  const named = await git(top, ["symbolic-ref", "--short", "-q", "refs/remotes/origin/HEAD"]);
  const names = named.code === 0 ? [named.stdout.trim()] : ["origin/main", "origin/master"];
  for (const name of names) {
    const r = await git(top, ["merge-base", head, `refs/remotes/${name}`]);
    if (r.code === 0) return { name: name.replace(/^origin\//, ""), commit: r.stdout.trim() };
  }
  return undefined;
}
