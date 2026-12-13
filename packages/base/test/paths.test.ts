import { chmodSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  ensurePrivateDir,
  isPlainName,
  keelPaths,
  keySegment,
  ownDir,
  pathErrno,
} from "../src/paths.ts";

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

describe("isPlainName", () => {
  it.each([
    ["session-1", true],
    ["A.b_c-9", true],
    ["a..b", true],
    ["x".repeat(64), true],
    ["x".repeat(65), false],
    ["", false],
    [".hidden", false],
    ["-flag", false],
    ["_lead", false],
    ["a/b", false],
    ["../x", false],
    ["a b", false],
  ])("%j is plain: %s", (name, plain) => {
    expect(isPlainName(name)).toBe(plain);
  });

  it("takes its own length limit", () => {
    expect(isPlainName("x".repeat(100), { maxLength: 100 })).toBe(true);
    expect(isPlainName("x".repeat(101), { maxLength: 100 })).toBe(false);
    expect(() => isPlainName("x", { maxLength: 0 })).toThrow();
  });
});

describe("keySegment", () => {
  it.each([
    ["pool-key.1", "pool-key.1"],
    ["", "_"],
    ["Device", "_44evice"],
    ["a_b", "a_5fb"],
    ["a/b", "a_2fb"],
    ["..", "_2e."],
    ["-x", "_2dx"],
    ["é", "_c3_a9"],
  ])("encodes %j as %j", (key, segment) => {
    expect(keySegment(key)).toBe(segment);
  });

  it("keeps distinct keys apart, case and escapes included", () => {
    const keys = ["a", "A", "_61", "a_", "a/", "a\\", ".", "", "_", "a b", "a+b"];
    const segments = keys.map(keySegment);
    expect(new Set(segments).size).toBe(keys.length);
    for (const s of segments) expect(s).toMatch(/^[a-z0-9_][a-z0-9._-]*$/);
  });

  it("shortens a long key to a prefix and a hash, still distinct", () => {
    const a = keySegment("k".repeat(200));
    const b = keySegment(`${"k".repeat(199)}j`);
    expect(a).toMatch(/^k{64}_h[0-9a-f]{32}$/);
    expect(b).not.toBe(a);
    expect(keySegment("k".repeat(64))).toBe("k".repeat(64));
    // The prefix is cut between escapes, never inside one.
    expect(keySegment("A".repeat(40))).toMatch(/^(_41){21}_h[0-9a-f]{32}$/);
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
