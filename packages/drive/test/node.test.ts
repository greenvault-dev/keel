import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { KeelPaths } from "@keel-kit/base/paths";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { assertInScratch, readMachineConfig, scratchDir } from "../src/node.ts";

let root: string;
let paths: KeelPaths;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "drive-node-")));
  paths = { config: join(root, "config"), state: join(root, "state"), cache: join(root, "cache") };
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("scratchDir", () => {
  it("takes KEEL_DRIVE_SCRATCH first", () => {
    const dir = join(root, "given");
    const r = scratchDir({ session: "s1", env: { KEEL_DRIVE_SCRATCH: dir }, paths, cwd: root });
    expect(r).toEqual({ ok: true, value: dir });
    expect(statSync(dir).isDirectory()).toBe(true);
  });

  it("refuses a relative KEEL_DRIVE_SCRATCH", () => {
    const r = scratchDir({
      session: "s1",
      env: { KEEL_DRIVE_SCRATCH: "rel/dir" },
      paths,
      cwd: root,
    });
    expect(r.ok ? "ok" : r.error.kind).toBe("USAGE");
  });

  it("uses the git root next, created 0700", () => {
    const repo = join(root, "repo");
    mkdirSync(join(repo, ".git"), { recursive: true });
    mkdirSync(join(repo, "sub", "deep"), { recursive: true });
    const r = scratchDir({
      session: "s1",
      env: {},
      paths,
      cwd: join(repo, "sub", "deep"),
      ceiling: root,
    });
    const want = join(repo, ".claude", "tmp", "drive", "s1");
    expect(r).toEqual({ ok: true, value: want });
    expect(statSync(want).mode & 0o777).toBe(0o700);
  });

  it("falls back to the cache outside a repository", () => {
    // The ceiling keeps the walk inside this test's folder, wherever the temp folder sits.
    const r = scratchDir({
      session: "s1",
      env: { KEEL_DRIVE_SCRATCH: "" },
      paths,
      cwd: root,
      ceiling: root,
    });
    expect(r).toEqual({ ok: true, value: join(paths.cache, "drive", "scratch", "s1") });
  });

  it("stops the git-root walk at the ceiling", () => {
    mkdirSync(join(root, ".git"));
    const inner = join(root, "inner");
    mkdirSync(inner);
    const r = scratchDir({ session: "s1", env: {}, paths, cwd: inner, ceiling: inner });
    expect(r).toEqual({ ok: true, value: join(paths.cache, "drive", "scratch", "s1") });
    expect(existsSync(join(root, ".claude"))).toBe(false);
  });

  it("refuses a session name that is a path", () => {
    for (const session of ["../x", "a/b", "", ".hidden"]) {
      const r = scratchDir({ session, env: {}, paths, cwd: root });
      expect(r.ok ? "ok" : r.error.kind, session).toBe("USAGE");
    }
  });
});

describe("assertInScratch", () => {
  let scratch: string;
  beforeEach(() => {
    scratch = join(root, "scratch");
    mkdirSync(scratch);
  });

  it("takes relative paths inside scratch", () => {
    expect(assertInScratch("shots/a.png", scratch)).toEqual({
      ok: true,
      value: join(scratch, "shots", "a.png"),
    });
    expect(assertInScratch(join(scratch, "b.png"), scratch)).toEqual({
      ok: true,
      value: join(scratch, "b.png"),
    });
  });

  it("refuses paths that leave scratch", () => {
    for (const p of ["../out.png", join(root, "out.png"), ".", "a/../../out.png"]) {
      const r = assertInScratch(p, scratch);
      expect(r.ok ? "ok" : r.error.kind, p).toBe("USAGE");
    }
  });

  it("refuses a symlink that points out of scratch", () => {
    mkdirSync(join(root, "outside"));
    symlinkSync(join(root, "outside"), join(scratch, "link"));
    const r = assertInScratch("link/shot.png", scratch);
    expect(r.ok ? "ok" : r.error.kind).toBe("USAGE");
  });

  it("refuses a dangling file link that points out of scratch", () => {
    mkdirSync(join(root, "outside"));
    symlinkSync(join(root, "outside", "escaped.png"), join(scratch, "shot.png"));
    const r = assertInScratch("shot.png", scratch);
    expect(r.ok ? "ok" : r.error.kind).toBe("USAGE");
    expect(existsSync(join(root, "outside", "escaped.png"))).toBe(false);
  });

  it("refuses a dangling folder link that points out of scratch", () => {
    symlinkSync(join(root, "outside", "gone"), join(scratch, "dlink"));
    const r = assertInScratch("dlink/x.png", scratch);
    expect(r.ok ? "ok" : r.error.kind).toBe("USAGE");
  });

  it("follows a relative dangling link that stays inside scratch to its target", () => {
    mkdirSync(join(scratch, "shots"));
    symlinkSync("../later.png", join(scratch, "shots", "now.png"));
    expect(assertInScratch("shots/now.png", scratch)).toEqual({
      ok: true,
      value: join(scratch, "later.png"),
    });
  });

  it("refuses a dangling link chain that loops", () => {
    symlinkSync(join(scratch, "b"), join(scratch, "a"));
    symlinkSync(join(scratch, "a"), join(scratch, "b"));
    const r = assertInScratch("a", scratch);
    expect(r.ok ? "ok" : r.error.kind).toBe("USAGE");
  });

  it("refuses when scratch is missing", () => {
    const r = assertInScratch("a.png", join(root, "gone"));
    expect(r.ok ? "ok" : r.error.kind).toBe("USAGE");
  });
});

describe("readMachineConfig", () => {
  it("is empty without a file", () => {
    expect(readMachineConfig(paths)).toEqual({ ok: true, value: {} });
  });

  it("reads a valid file", () => {
    mkdirSync(paths.config, { recursive: true });
    writeFileSync(
      join(paths.config, "drive.json"),
      JSON.stringify({ aliases: { phone: "ABCD1234" } }),
    );
    expect(readMachineConfig(paths)).toEqual({
      ok: true,
      value: { aliases: { phone: "ABCD1234" } },
    });
  });

  it("names the file and the problem", () => {
    mkdirSync(paths.config, { recursive: true });
    const file = join(paths.config, "drive.json");
    writeFileSync(file, "{ not json");
    const bad = readMachineConfig(paths);
    expect(bad.ok ? "" : bad.error.message).toContain("is not valid JSON");
    writeFileSync(file, JSON.stringify({ runner: { port: "8100" } }));
    const wrong = readMachineConfig(paths);
    expect(wrong.ok ? "" : wrong.error.message).toContain("runner.port");
  });
});
