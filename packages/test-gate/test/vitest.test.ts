// The temp folder helpers: the swept folder a config points TMPDIR at, and tempDir for tests.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, sep } from "node:path";
import { memoryLogger } from "@keel-kit/log/testing/logger";
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { chooseTmpDir, fallbackName } from "../src/tmp.ts";
import { TMP_MAX_AGE_MS, tempDir, useSweptTmp } from "../src/vitest.ts";

const KEYS = ["TMPDIR", "TMP", "TEMP", "KEEL_CACHE_HOME", "XDG_CACHE_HOME"] as const;
let saved: Record<string, string | undefined> = {};

beforeEach(() => {
  saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
});

afterEach(() => {
  for (const k of KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

const short = "/home/someone/.cache/keel/test-gate/tmp";
const long = `/home/${"a".repeat(40)}/.cache/keel/test-gate/tmp`;

it.each<[string, string, string, number | undefined, string]>([
  ["the cache folder when it is short enough", short, "/tmp", 1000, short],
  [
    "the per-user system temp fallback when the cache folder is too long",
    long,
    "/var/tmp",
    1000,
    "/var/tmp/ktg-1000",
  ],
  ["the inherited fallback without nesting", long, "/var/tmp/ktg-1000", 1000, "/var/tmp/ktg-1000"],
  [
    "another user's fallback as the parent, not as the folder",
    long,
    "/var/tmp/ktg-1001",
    1000,
    "/var/tmp/ktg-1001/ktg-1000",
  ],
  ["a fallback without a uid where there is none", long, "/var/tmp", undefined, "/var/tmp/ktg"],
  [
    "the per-user fallback below a stock macOS temp folder",
    long,
    "/var/folders/7q/abcdefghijklmnopqrstuvwxyz0123/T",
    501,
    "/var/folders/7q/abcdefghijklmnopqrstuvwxyz0123/T/ktg-501",
  ],
  ["the cache folder when neither is short enough", long, `/${"b".repeat(60)}`, 1000, long],
])("chooseTmpDir picks %s", (_name, own, sys, uid, chosen) => {
  expect(chooseTmpDir(own, sys, uid)).toBe(chosen);
});

/** A long cache folder and a short system temp folder, so the default is the per-user fallback. */
function fallbackSetup(): string {
  const sys = mkdtempSync(join("/tmp", "ktg-sys-"));
  onTestFinished(() => rmSync(sys, { recursive: true, force: true }));
  process.env.KEEL_CACHE_HOME = join(tempDir("keel-test-gate-cache-"), "c".repeat(64));
  process.env.TMPDIR = sys;
  return sys;
}

function age(path: string, ms: number): void {
  const t = new Date(Date.now() - ms);
  utimesSync(path, t, t);
}

describe("useSweptTmp", () => {
  it("points the temp variables at a private folder and removes only old entries", () => {
    const dir = join(tempDir("keel-test-gate-swept-"), "tmp");
    mkdirSync(join(dir, "old", "client"), { recursive: true });
    writeFileSync(join(dir, "old", "client", "x"), "x");
    mkdirSync(join(dir, "fresh"));
    for (const p of ["old/client/x", "old/client", "old"])
      age(join(dir, p), TMP_MAX_AGE_MS + 60_000);
    age(join(dir, "fresh"), 60_000);
    const logger = memoryLogger();
    expect(useSweptTmp({ dir, logger })).toBe(dir);
    expect([process.env.TMPDIR, process.env.TMP, process.env.TEMP]).toEqual([dir, dir, dir]);
    expect(tmpdir()).toBe(dir);
    expect(readdirSync(dir)).toEqual(["fresh"]);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    expect(logger.lines).toMatchObject([{ event: "test_gate_tmp_swept", removed: 1 }]);
  });

  it("judges age by the clock it is given", () => {
    const dir = join(tempDir("keel-test-gate-swept-"), "tmp");
    mkdirSync(join(dir, "made-now"), { recursive: true });
    const later = { now: () => Date.now() + TMP_MAX_AGE_MS + 60_000 };
    expect(useSweptTmp({ dir })).toBe(dir);
    expect(readdirSync(dir)).toEqual(["made-now"]);
    expect(useSweptTmp({ dir, clock: later })).toBe(dir);
    expect(readdirSync(dir)).toEqual([]);
  });

  it("is idempotent: a second call keeps the same folder and nests nothing", () => {
    process.env.KEEL_CACHE_HOME = tempDir("keel-test-gate-cache-");
    const first = useSweptTmp();
    const second = useSweptTmp();
    expect(second).toBe(first);
    expect(readdirSync(first)).toEqual([]);
  });

  it("a process that inherited the fallback keeps it and nests no second fallback", () => {
    const sys = fallbackSetup();
    const first = useSweptTmp();
    const second = useSweptTmp();
    expect(first).toBe(join(sys, fallbackName(process.getuid?.())));
    expect(second).toBe(first);
    expect(readdirSync(first)).toEqual([]);
  });

  it("the folder it chooses leaves room for a Vitest folder and a socket name within 104 bytes", () => {
    fallbackSetup();
    const dir = useSweptTmp();
    const vitestFolder = `/${"x".repeat(21)}`;
    expect(Buffer.byteLength(`${dir}${vitestFolder}/vitest-pool.sock`)).toBeLessThanOrEqual(104);
  });

  it("warns when neither default folder is short enough, and still uses the cache folder", () => {
    const sys = join(tempDir("keel-test-gate-sys-"), "s".repeat(64));
    mkdirSync(sys);
    process.env.KEEL_CACHE_HOME = join(tempDir("keel-test-gate-cache-"), "c".repeat(64));
    process.env.TMPDIR = sys;
    const logger = memoryLogger();
    const dir = useSweptTmp({ logger });
    expect(dir).toBe(join(process.env.KEEL_CACHE_HOME, "test-gate", "tmp"));
    expect(logger.lines).toMatchObject([{ event: "test_gate_tmp_long", dir }]);
  });

  it("warns that a relative KEEL_CACHE_HOME is ignored and uses the next root", () => {
    const xdg = tempDir("keel-test-gate-xdg-");
    process.env.KEEL_CACHE_HOME = "rel-cache";
    process.env.XDG_CACHE_HOME = xdg;
    const logger = memoryLogger();
    const dir = useSweptTmp({ logger });
    expect(logger.lines).toContainEqual(
      expect.objectContaining({ event: "test_gate_path_ignored", name: "KEEL_CACHE_HOME" }),
    );
    expect([
      join(xdg, "keel", "test-gate", "tmp"),
      join(saved.TMPDIR ?? tmpdir(), fallbackName(process.getuid?.())),
    ]).toContain(dir);
  });

  it("chooses a folder outside the repository and outside node_modules", () => {
    process.env.KEEL_CACHE_HOME = tempDir("keel-test-gate-cache-");
    const dir = useSweptTmp();
    expect(dir.startsWith(`${process.cwd()}${sep}`)).toBe(false);
    expect(dir.split(sep)).not.toContain("node_modules");
    expect([
      join(process.env.KEEL_CACHE_HOME, "test-gate", "tmp"),
      join(saved.TMPDIR ?? tmpdir(), fallbackName(process.getuid?.())),
    ]).toContain(dir);
  });

  it("takes a relative folder from the working directory", () => {
    const root = tempDir("keel-test-gate-swept-");
    const cwd = process.cwd();
    process.chdir(root);
    try {
      expect(useSweptTmp({ dir: "rel-tmp" })).toBe(join(realpathSync(root), "rel-tmp"));
    } finally {
      process.chdir(cwd);
    }
  });

  it("keeps an entry in which something below changed recently", () => {
    const dir = join(tempDir("keel-test-gate-swept-"), "tmp");
    mkdirSync(join(dir, "watch", "project"), { recursive: true });
    writeFileSync(join(dir, "watch", "project", "hash"), "x");
    age(join(dir, "watch", "project"), TMP_MAX_AGE_MS + 60_000);
    age(join(dir, "watch"), TMP_MAX_AGE_MS + 60_000);
    useSweptTmp({ dir });
    expect(readdirSync(dir)).toEqual(["watch"]);
  });

  it("refuses a folder that is a symbolic link, and leaves its target alone", () => {
    const root = tempDir("keel-test-gate-swept-");
    const target = join(root, "target");
    mkdirSync(target, { mode: 0o755 });
    mkdirSync(join(target, "old"));
    age(join(target, "old"), TMP_MAX_AGE_MS + 60_000);
    symlinkSync(target, join(root, "link"));
    const before = tmpdir();
    const logger = memoryLogger();
    expect(useSweptTmp({ dir: join(root, "link"), logger })).toBe(before);
    expect(statSync(target).mode & 0o777).toBe(0o755);
    expect(readdirSync(target)).toEqual(["old"]);
    expect(logger.lines).toMatchObject([{ event: "test_gate_tmp_unusable", kind: "symlink" }]);
  });

  it("leaves the temp folder alone and warns when the folder cannot be made", () => {
    const file = join(tempDir("keel-test-gate-swept-"), "file");
    writeFileSync(file, "x");
    const before = tmpdir();
    const logger = memoryLogger();
    expect(useSweptTmp({ dir: file, logger })).toBe(before);
    expect(tmpdir()).toBe(before);
    expect(logger.lines).toMatchObject([
      { event: "test_gate_tmp_unusable", kind: "not_directory" },
    ]);
  });
});

describe("tempDir in a test", () => {
  const seen: string[] = [];

  it("makes a folder under the temp folder", () => {
    const dir = tempDir("keel-test-gate-dir-");
    seen.push(dir);
    expect(dirname(dir)).toBe(tmpdir());
    expect(basename(dir).startsWith("keel-test-gate-dir-")).toBe(true);
    writeFileSync(join(dir, "f"), "x");
  });

  it("removed the previous test's folder with its contents", () => {
    expect(seen).toHaveLength(1);
    expect(existsSync(seen[0] ?? "")).toBe(false);
  });

  it.fails("removes the folder of a failing test too", () => {
    seen.push(tempDir("keel-test-gate-fail-"));
    throw new Error("fails on purpose");
  });

  it("removed the failing test's folder", () => {
    expect(seen).toHaveLength(2);
    expect(existsSync(seen[1] ?? "")).toBe(false);
  });
});

describe("tempDir in hooks", () => {
  const each: string[] = [];
  let all = "";

  beforeEach(() => {
    each.push(tempDir("keel-test-gate-each-"));
  });

  it("a folder made in beforeEach exists during its test", () => {
    all = tempDir("keel-test-gate-inner-");
    expect(existsSync(each[0] ?? "")).toBe(true);
  });

  it("the next test gets a fresh one and the last is gone", () => {
    expect(each).toHaveLength(2);
    expect(existsSync(each[0] ?? "")).toBe(false);
    expect(existsSync(each[1] ?? "")).toBe(true);
    expect(existsSync(all)).toBe(false);
  });
});

/** Resolves after the pending callbacks and one turn of timers, so a finished test's hooks have run. */
const settled = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

describe("tempDir in concurrent tests", () => {
  const otherStarted = Promise.withResolvers<void>();
  const made = Promise.withResolvers<void>();
  const otherDone = Promise.withResolvers<void>();

  it.concurrent("a folder stays while its own test runs, though another test ends first", async () => {
    await otherStarted.promise; // the other test started last, so it is Vitest's current test now
    const plain = tempDir("keel-test-gate-concurrent-");
    made.resolve();
    await otherDone.promise;
    await settled();
    expect(existsSync(plain)).toBe(true);
  });

  it.concurrent("the other test", async ({ onTestFinished: finished }) => {
    finished(() => otherDone.resolve());
    otherStarted.resolve();
    await made.promise;
  });

  let withContext = "";
  it.concurrent("with its context, a folder is made for that test", async (ctx) => {
    withContext = tempDir("keel-test-gate-concurrent-ctx-", ctx);
    expect(existsSync(withContext)).toBe(true);
  });

  it("removed the folder made with a test's context when that test ended", () => {
    expect(withContext).not.toBe("");
    expect(existsSync(withContext)).toBe(false);
  });
});
