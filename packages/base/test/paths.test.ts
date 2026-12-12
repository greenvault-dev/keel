import { chmodSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ensurePrivateDir, keelPaths, ownDir, pathErrno } from "../src/paths.ts";

const home = "/home/someone";

describe("keelPaths", () => {
  it.each([
    [
      "the XDG defaults under home",
      {},
      [
        "/home/someone/.config/keel",
        "/home/someone/.local/state/keel",
        "/home/someone/.cache/keel",
      ],
    ],
    [
      "the XDG variables, with keel appended",
      { XDG_CONFIG_HOME: "/x/c", XDG_STATE_HOME: "/x/s", XDG_CACHE_HOME: "/x/k" },
      ["/x/c/keel", "/x/s/keel", "/x/k/keel"],
    ],
    [
      "the KEEL variables over the XDG ones",
      {
        KEEL_CONFIG_HOME: "/k/c",
        KEEL_STATE_HOME: "/k/s",
        KEEL_CACHE_HOME: "/k/k",
        XDG_CONFIG_HOME: "/x/c",
        XDG_STATE_HOME: "/x/s",
        XDG_CACHE_HOME: "/x/k",
      },
      ["/k/c", "/k/s", "/k/k"],
    ],
    [
      "empty and relative values ignored",
      { KEEL_STATE_HOME: "", XDG_STATE_HOME: "relative/state", XDG_CACHE_HOME: "/x/k" },
      ["/home/someone/.config/keel", "/home/someone/.local/state/keel", "/x/k/keel"],
    ],
  ])("resolves %s", (_name, env: Record<string, string>, [config, state, cache]) => {
    expect(keelPaths(env, { home })).toEqual({ config, state, cache });
  });
});

describe("ownDir", () => {
  it("joins one segment and refuses anything else", () => {
    expect(ownDir("/r", "drive")).toBe("/r/drive");
    for (const bad of ["", "..", "a/b", "Upper", "../x"]) expect(() => ownDir("/r", bad)).toThrow();
  });
});

describe("ensurePrivateDir", () => {
  let dir = "";
  afterEach(() => {
    if (dir !== "") rmSync(dir, { recursive: true, force: true });
  });

  it("creates missing directories 0700 and narrows an existing one", () => {
    dir = mkdtempSync(join(tmpdir(), "keel-base-"));
    const target = join(dir, "a", "b");
    expect(ensurePrivateDir(target)).toEqual({ ok: true, value: target });
    expect(statSync(target).mode & 0o777).toBe(0o700);
    const open = join(dir, "open");
    mkdirSync(open);
    chmodSync(open, 0o755);
    expect(ensurePrivateDir(open).ok).toBe(true);
    expect(statSync(open).mode & 0o777).toBe(0o700);
  });

  it("returns not_directory for a file", () => {
    dir = mkdtempSync(join(tmpdir(), "keel-base-"));
    const file = join(dir, "file");
    writeFileSync(file, "x");
    expect(ensurePrivateDir(file)).toMatchObject({
      ok: false,
      error: { kind: "not_directory", path: file },
    });
  });
});

describe("pathErrno", () => {
  it("maps the closed set and folds everything else into other", () => {
    const codes = ["EACCES", "EROFS", "ENOSPC", "ENOTDIR", "EPERM", "EIO", "EMFILE", undefined];
    expect(codes.map((code) => pathErrno({ code }))).toEqual([
      "EACCES",
      "EROFS",
      "ENOSPC",
      "ENOTDIR",
      "EPERM",
      "EIO",
      "other",
      "other",
    ]);
    expect(pathErrno(new Error("no code"))).toBe("other");
  });
});
