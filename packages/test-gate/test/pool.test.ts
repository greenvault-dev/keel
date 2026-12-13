// Which lock a run takes: remotes normalized to one key, worktrees and clones sharing it, no credentials.
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, realpathSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fakeExec } from "@keel-kit/proc/testing/exec";
import { beforeAll, expect, it } from "vitest";
import { gateLockPath, poolKey } from "../src/index.ts";
import { remoteKey } from "../src/pool.ts";
import { tempDir } from "../src/vitest.ts";

const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };

function git(cwd: string, ...args: string[]): void {
  execFileSync("git", ["-C", cwd, ...args], { env: gitEnv, stdio: "ignore" });
}

/** A repository at root/name; its config gets the origin and any extra lines written straight in. */
function repo(root: string, name: string, origin?: string, extra = ""): string {
  const dir = join(root, name);
  mkdirSync(dir);
  git(dir, "init", "-q");
  // Written straight into the config: one git process less per repository.
  const remote = origin === undefined ? "" : `[remote "origin"]\n\turl = ${origin}\n`;
  appendFileSync(join(dir, ".git", "config"), remote + extra);
  return dir;
}

it.each<[string, string]>([
  ["git@example.com:Owner/Repo.git", "example.com/owner/repo"],
  ["ssh://git@example.com:22/owner/repo.git", "example.com/owner/repo"],
  ["ssh://example.com/owner/repo", "example.com/owner/repo"],
  ["https://example.com/owner/repo", "example.com/owner/repo"],
  ["https://EXAMPLE.com/owner/repo.git/", "example.com/owner/repo"],
  ["https://user:canary-7f3a@example.com:8443/owner/repo.git", "example.com/owner/repo"],
  ["git://example.org/group/sub/repo.git", "example.org/group/sub/repo"],
  ["example.net:repo", "example.net/repo"],
  ["user:canary-4d1e@example.com:owner/repo.git", "example.com/owner/repo"],
  ["https://example.com/owner/re%zzpo.git", "example.com/owner/re%zzpo"],
  ["https://example.com/owner/re%2dpo.git", "example.com/owner/re-po"],
])("remoteKey(%s) is %s", (url, key) => {
  expect(remoteKey(url)).toBe(key);
});

it.each(["/srv/repo.git", "./sibling", "../sibling", "file:///srv/repo.git"])(
  "remoteKey leaves the local remote %s to the caller",
  (url) => {
    expect(remoteKey(url)).toBeUndefined();
  },
);

it("runs git through the injected Exec", async () => {
  const exec = fakeExec({
    "git -C /work remote get-url origin": { stdout: "git@example.com:owner/repo.git\n" },
    "git -C /work rev-parse --path-format=absolute --git-common-dir": { stdout: "/work/.git\n" },
  });
  expect(await poolKey("/work", { exec })).toBe("example.com/owner/repo");
  expect(exec.calls.map((c) => c.args.slice(2).join(" "))).toContain("remote get-url origin");
});

it("falls back to the folder itself when git cannot run", async () => {
  expect(await poolKey("/work", { exec: fakeExec({}) })).toBe("/work");
});

// One set of scratch repositories for the real-git cases, built once.
const r = {
  root: "",
  ssh: "",
  https: "",
  main: "",
  tree: "",
  bare: "",
  byPath: "",
  byUrl: "",
  networked: "",
  cloneOfClone: "",
  shorthand: "",
  loopA: "",
};

beforeAll(() => {
  const root = tempDir("keel-test-gate-pool-");
  r.root = root;
  r.ssh = repo(root, "ssh", "git@example.com:owner/repo.git");
  r.https = repo(root, "https", "https://someone:canary-91c2@example.com/owner/repo");
  r.main = repo(root, "main");
  git(
    r.main,
    "-c",
    "user.name=t",
    "-c",
    "user.email=t@example.com",
    "commit",
    "-q",
    "--allow-empty",
    "-m",
    "c",
  );
  r.tree = join(root, "tree");
  git(r.main, "worktree", "add", "-q", r.tree);
  mkdirSync(join(r.main, "sub"));
  r.bare = join(root, "origin.git");
  git(root, "init", "-q", "--bare", r.bare);
  r.byPath = repo(root, "by-path", r.bare);
  r.byUrl = repo(root, "by-url", `file://${r.bare}`);
  r.networked = repo(root, "networked", "https://example.com/owner/net.git");
  r.cloneOfClone = repo(root, "clone-of-clone", r.networked);
  r.shorthand = repo(
    root,
    "shorthand",
    "gh:owner/repo",
    '[url "https://example.com/"]\n\tinsteadOf = gh:\n',
  );
  r.loopA = repo(root, "loop-a", join(root, "loop-b"));
  repo(root, "loop-b", r.loopA);
});

it("the SSH and HTTPS origins of one remote give one key, without credentials", async () => {
  expect(await poolKey(r.ssh)).toBe("example.com/owner/repo");
  expect(await poolKey(r.https)).toBe("example.com/owner/repo");
  expect(gateLockPath({ state: r.root }, await poolKey(r.https))).not.toContain("canary");
});

it("an origin written with an insteadOf shorthand keys like the full URL", async () => {
  expect(await poolKey(r.shorthand)).toBe("example.com/owner/repo");
});

it("a worktree, its main checkout and a subfolder give one key", async () => {
  const key = realpathSync(join(r.main, ".git"));
  expect(await poolKey(r.main)).toBe(key);
  expect(await poolKey(r.tree)).toBe(key);
  expect(await poolKey(join(r.main, "sub"))).toBe(key);
});

it("a clone whose origin is a path or a file URL on this machine shares that repository's key", async () => {
  const key = realpathSync(r.bare);
  expect(await poolKey(r.bare)).toBe(key);
  expect(await poolKey(r.byPath)).toBe(key);
  expect(await poolKey(r.byUrl)).toBe(key);
});

it("a clone of a clone keys on the first clone's network origin", async () => {
  expect(await poolKey(r.cloneOfClone)).toBe("example.com/owner/net");
});

it("two repositories that are each other's origin share one key", async () => {
  expect(await poolKey(r.loopA)).toBe(await poolKey(join(r.root, "loop-b")));
});

it("outside git the key is the folder itself", async () => {
  const root = tempDir("keel-test-gate-pool-");
  expect(await poolKey(root)).toBe(realpathSync(root));
});

it.each<[string, string]>([
  ["global", "global.lock"],
  ["shared-db", "shared-db.lock"],
  ["example.com/owner/repo", "example.com_2fowner_2frepo.lock"],
])("gateLockPath of the pool %s is one file under <state>/test-gate", (pool, file) => {
  const path = gateLockPath({ state: "/state" }, pool);
  expect(basename(path)).toBe(file);
  expect(dirname(path)).toBe(join("/state", "test-gate"));
});

it("pools that differ only in case get different locks", () => {
  expect(gateLockPath({ state: "/state" }, "Pool")).not.toBe(
    gateLockPath({ state: "/state" }, "pool"),
  );
});
