import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { keySegment } from "@keel-kit/base/paths";
import { fakeClock } from "@keel-kit/base/testing/clock";
import { tryAcquire } from "@keel-kit/file-lock";
import { tempDir } from "@keel-kit/test-gate/vitest";
import { beforeEach, describe, expect, it } from "vitest";
import {
  installPinned,
  type PruneEntry,
  planPrune,
  prunePins,
  resolvePinned,
} from "../src/index.ts";
import { fixture, PLATFORM, writePin } from "./support/registry.ts";
import { listTree } from "./support/tree.ts";

const dir = (path: string): PruneEntry => ({ path, kind: "directory" });

describe("planPrune", () => {
  const keep = [
    { tool: "tool", version: "1.2.3" },
    { tool: "other", version: "2.0.0" },
  ];

  it.each([
    ["an older version of a kept tool", dir("tool/1.2.2"), true],
    ["a newer version of a kept tool", dir("tool/1.3.0"), true],
    ["the kept version", dir("tool/1.2.3"), false],
    ["a version of a tool not in keep", dir("third/1.0.0"), false],
    ["a name that is not x.y.z", dir("tool/latest"), false],
    ["a prerelease name", dir("tool/1.2.4-beta"), false],
    ["a link named like a version", { path: "tool/1.0.0", kind: "symlink" } as const, false],
    ["a file named like a version", { path: "tool/1.0.0", kind: "file" } as const, false],
    ["a stage left in a kept version", dir("tool/1.2.3/.stage-linux-x64-abc_DEF-1"), true],
    [
      "a quarantined tree in a kept version",
      dir("tool/1.2.3/linux-x64.corrupt-1700000000000"),
      true,
    ],
    ["a second quarantine of one ms", dir("tool/1.2.3/darwin-arm64.corrupt-17-2"), true],
    ["an install in a kept version", dir("tool/1.2.3/linux-x64"), false],
    ["an unknown name in a kept version", dir("tool/1.2.3/notes"), false],
    ["a stage of an unknown platform", dir("tool/1.2.3/.stage-win32-x64-abc"), false],
    [
      "a linked stage",
      { path: "tool/1.2.3/.stage-linux-x64-abc", kind: "symlink" } as const,
      false,
    ],
    ["a deeper path", dir("tool/1.2.2/linux-x64"), false],
  ])("%s: removed %s", (_name, entry, removed) => {
    expect(planPrune([entry], keep)).toEqual(removed ? [entry] : []);
  });

  it("removes nothing when nothing is kept", () => {
    expect(planPrune([dir("tool/1.2.2")], [])).toEqual([]);
  });
});

describe("prunePins", () => {
  let t: { dir: string };
  beforeEach((ctx) => {
    t = { dir: tempDir("cli-pin-", ctx) };
  });

  function seed(cacheRoot: string): void {
    for (const path of [
      "tool/1.2.2/linux-x64/bin",
      "tool/1.1.0/linux-x64",
      "third/0.1.0/linux-x64",
    ]) {
      mkdirSync(join(cacheRoot, ...path.split("/")), { recursive: true });
    }
    mkdirSync(join(cacheRoot, "tool", "1.2.3", `.stage-${PLATFORM}-old`), { recursive: true });
    mkdirSync(join(cacheRoot, "tool", "1.2.3", `${PLATFORM}.corrupt-5`), { recursive: true });
    writeFileSync(join(cacheRoot, "tool", "README"), "kept");
    mkdirSync(join(t.dir, "outside", "1.0.0"), { recursive: true });
    symlinkSync(join(t.dir, "outside", "1.0.0"), join(cacheRoot, "tool", "1.0.0"));
  }

  it("removes nothing while a kept pin does not resolve", async () => {
    const f = fixture(t.dir);
    seed(f.cacheRoot);
    const before = listTree(f.cacheRoot);
    expect(await prunePins({ ...f.options, pins: [f.ref] })).toMatchObject({
      ok: false,
      error: { kind: "missing" },
    });
    expect(listTree(f.cacheRoot)).toEqual(before);
  });

  it.each([
    ["the second of two pins is missing", "missing"],
    ["the second of two pins is a mismatch", "mismatch"],
  ] as const)("removes nothing while %s", async (_name, kind) => {
    const f = fixture(t.dir);
    expect((await installPinned(f.ref, f.options)).ok).toBe(true);
    const second = writePin(t.dir, { ...f.pin, tool: "second" }, "second");
    if (kind === "mismatch") {
      expect((await installPinned(second, f.options)).ok).toBe(true);
      writeFileSync(join(f.cacheRoot, "second", "1.2.3", PLATFORM, "lib", "helper.txt"), "changed");
    }
    seed(f.cacheRoot);
    const before = listTree(f.cacheRoot);
    expect(await prunePins({ ...f.options, pins: [f.ref, second] })).toMatchObject({
      ok: false,
      error: { kind },
    });
    expect(listTree(f.cacheRoot)).toEqual(before);
  });

  it("judges install locks on the caller's clock", async () => {
    const f = fixture(t.dir);
    expect((await installPinned(f.ref, f.options)).ok).toBe(true);
    mkdirSync(join(f.cacheRoot, "tool", "1.2.2"), { recursive: true });
    const fake = fakeClock({ now: 1_700_000_000_000 });
    let reads = 0;
    const clock = {
      now: () => {
        reads += 1;
        return fake.now();
      },
      setTimeout: (fn: () => void, ms: number) => fake.setTimeout(fn, ms),
    };
    const r = await prunePins({ ...f.options, clock, pins: [f.ref] });
    expect(r.ok && r.value.removed).toEqual([join(f.cacheRoot, "tool", "1.2.2")]);
    expect(reads).toBeGreaterThan(0);
  });

  it("removes other versions of the kept tool and leftovers, and nothing else", async () => {
    const f = fixture(t.dir);
    expect((await installPinned(f.ref, f.options)).ok).toBe(true);
    seed(f.cacheRoot);
    const r = await prunePins({ ...f.options, pins: [f.ref] });
    expect(r.ok && [...r.value.removed].toSorted()).toEqual(
      [
        join(f.cacheRoot, "tool", "1.1.0"),
        join(f.cacheRoot, "tool", "1.2.2"),
        join(f.cacheRoot, "tool", "1.2.3", `.stage-${PLATFORM}-old`),
        join(f.cacheRoot, "tool", "1.2.3", `${PLATFORM}.corrupt-5`),
      ].toSorted(),
    );
    // The install itself is checked by resolve; the listing shows everything around it.
    expect(resolvePinned(f.ref, f.options).ok).toBe(true);
    expect(listTree(f.cacheRoot).filter((p) => !p.startsWith(`tool/1.2.3/${PLATFORM}/`))).toEqual([
      "third/",
      "third/0.1.0/",
      "third/0.1.0/linux-x64/",
      "tool/",
      "tool/1.0.0@",
      "tool/1.2.3/",
      "tool/README",
    ]);
    expect(listTree(join(t.dir, "outside"))).toEqual(["1.0.0/"]);
  });

  it("skips a version whose install lock is held, and says so in skipped", async () => {
    const f = fixture(t.dir);
    expect((await installPinned(f.ref, f.options)).ok).toBe(true);
    mkdirSync(join(f.cacheRoot, "tool", "1.2.2", "linux-arm64"), { recursive: true });
    const lockRoot = f.options.lock?.root ?? "";
    const held = tryAcquire({
      path: join(lockRoot, keySegment(f.cacheRoot), "tool@1.2.2@linux-arm64"),
      liveness: { mode: "pid" },
    });
    expect(held.ok).toBe(true);
    expect(await prunePins({ ...f.options, pins: [f.ref] })).toEqual({
      ok: true,
      value: { removed: [], skipped: [join(f.cacheRoot, "tool", "1.2.2")] },
    });
    if (held.ok) held.value.release();
    expect(await prunePins({ ...f.options, pins: [f.ref] })).toEqual({
      ok: true,
      value: { removed: [join(f.cacheRoot, "tool", "1.2.2")], skipped: [] },
    });
  });
});

describe("installPinned and leftovers", () => {
  let t: { dir: string };
  beforeEach((ctx) => {
    t = { dir: tempDir("cli-pin-", ctx) };
  });

  it("never touches another installer's stage; prune removes it once the pin resolves", async () => {
    // An installer that does not share this lock folder may be writing it right now.
    const f = fixture(t.dir);
    const other = join(f.cacheRoot, "tool", "1.2.3", `.stage-${PLATFORM}-other`);
    mkdirSync(join(other, "tree"), { recursive: true });
    expect((await installPinned(f.ref, f.options)).ok).toBe(true);
    expect(listTree(other)).toEqual(["tree/"]);
    expect(await prunePins({ ...f.options, pins: [f.ref] })).toEqual({
      ok: true,
      value: { removed: [other], skipped: [] },
    });
  });
});
