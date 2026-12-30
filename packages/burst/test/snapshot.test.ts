// takeSnapshot and restoreScript together, with real git: what arrives is what was here, secrets aside.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { systemClock } from "@keel-kit/base";
import { boundedExec } from "@keel-kit/proc";
import { tempDir } from "@keel-kit/test-gate/vitest";
import { expect, it } from "vitest";
import { looksSecret, takeSnapshot } from "../src/index.ts";
import { restoreScript } from "../src/remote.ts";

const env = {
  PATH: process.env["PATH"] ?? "",
  HOME: "/nonexistent",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_AUTHOR_NAME: "a",
  GIT_AUTHOR_EMAIL: "a@localhost",
  GIT_COMMITTER_NAME: "a",
  GIT_COMMITTER_EMAIL: "a@localhost",
};
const exec = boundedExec({ clock: systemClock, env });
const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", args, { cwd, env, encoding: "utf8" }).trimEnd();

/** main has two commits; the branch adds one and leaves changes of every kind open. */
function checkout(): string {
  const repo = join(tempDir("keel-burst-repo-"), "my app");
  mkdirSync(join(repo, "sub"), { recursive: true });
  git(repo, "init", "-q", "-b", "main");
  const put = (path: string, text: string): void => writeFileSync(join(repo, path), text);
  put(".gitignore", "ignored\n");
  put("gone.txt", "gone\n");
  put("kept.txt", "one\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "first");
  git(repo, "update-ref", "refs/remotes/origin/main", "HEAD");
  git(repo, "checkout", "-qb", "feat/x");
  put("sub/new.txt", "committed\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "second");
  put("kept.txt", "two\n");
  rmSync(join(repo, "gone.txt"));
  put("staged.txt", "staged\n");
  git(repo, "add", "staged.txt");
  put("sub/ün [tracked].txt", "untracked\n");
  put("ignored", "x");
  put(".env", "TOKEN=x\n");
  put(".env.example", "TOKEN=\n");
  put("server.key", "x");
  return repo;
}

it("restores the branch, its base and every open change, and leaves secrets and ignored files", async () => {
  const repo = checkout();
  const before = git(repo, "status", "--porcelain");
  const s = await takeSnapshot({ cwd: join(repo, "sub"), dir: tempDir("keel-burst-snap-"), exec });
  if (!s.ok) throw new Error(s.error.message);
  expect(s.value).toMatchObject({
    name: "my app",
    subdir: "sub",
    branch: "feat/x",
    base: "main",
    withheld: [".env", "server.key"],
  });
  expect(git(repo, "status", "--porcelain")).toBe(before);

  const home = tempDir("keel-burst-home-");
  execFileSync("bash", ["-c", restoreScript(s.value)], {
    env: { ...env, HOME: home },
    input: readFileSync(s.value.bundle),
  });
  const there = join(home, "work", "my app");
  expect(git(there, "symbolic-ref", "--short", "HEAD")).toBe("feat/x");
  expect(git(there, "diff", "--name-only", "origin/main...HEAD")).toBe("sub/new.txt");
  expect(
    git(there, "-c", "core.quotePath=false", "status", "--porcelain", "-uall").split("\n"),
  ).toEqual([
    " D gone.txt",
    " M kept.txt",
    "?? .env.example",
    "?? staged.txt",
    '?? "sub/ün [tracked].txt"',
  ]);
  expect(readFileSync(join(there, "kept.txt"), "utf8")).toBe("two\n");
  expect([".env", "server.key", "ignored"].filter((f) => existsSync(join(there, f)))).toEqual([]);
});

it("says why a folder outside git cannot be packed", async () => {
  const dir = tempDir("keel-burst-none-");
  const s = await takeSnapshot({ cwd: dir, dir, exec });
  expect(s).toMatchObject({ ok: false, error: { kind: "step_failed", step: "snapshot" } });
});

it.each([
  [".env", true],
  ["app/.env.local", true],
  [".env.example", false],
  ["deploy.pem", true],
  ["id_ed25519", true],
  ["keyboard.ts", false],
])("looksSecret(%s) is %s", (path, secret) => {
  expect(looksSecret(path)).toBe(secret);
});
