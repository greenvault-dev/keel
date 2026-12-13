import { chmodSync, mkdirSync, readdirSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { keySegment } from "@keel-kit/base/paths";
import { fakeClock } from "@keel-kit/base/testing/clock";
import { fakeFetch } from "@keel-kit/base/testing/fetch";
import type { TarMember } from "@keel-kit/base/testing/tar";
import { tryAcquire } from "@keel-kit/file-lock";
import { memoryLogger } from "@keel-kit/log/testing/logger";
import { tempDir } from "@keel-kit/test-gate/vitest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ensurePinned, hashRelease, installPinned, resolvePinned } from "../src/index.ts";
import {
  FILES,
  fixture,
  PLATFORM,
  packageTgz,
  recordFor,
  sha256Of,
  sriOf,
  writePin,
} from "./support/registry.ts";
import { listTree, read } from "./support/tree.ts";

let t: { dir: string };
beforeEach((ctx) => {
  t = { dir: tempDir("cli-pin-", ctx) };
});

describe("ensurePinned", () => {
  it("installs a missing pin, then resolves it without the network", async () => {
    const f = fixture(t.dir);
    expect(resolvePinned(f.ref, f.options)).toMatchObject({
      ok: false,
      error: { kind: "missing" },
    });
    const installed = await ensurePinned(f.ref, f.options);
    expect(installed).toEqual({
      ok: true,
      value: { bin: join(f.dir, "bin", "tool"), dir: f.dir, version: "1.2.3" },
    });
    expect(listTree(f.dir)).toEqual(["bin/", "bin/tool", "lib/", "lib/helper.txt", "package.json"]);
    expect(read(join(f.dir, "bin", "tool"))).toBe(FILES["bin/tool"]?.body);
    expect(statSync(join(f.dir, "bin", "tool")).mode & 0o777).toBe(0o755);
    expect(statSync(join(f.dir, "package.json")).mode & 0o777).toBe(0o644);
    // Nothing is left beside the install: no stage, no tarball.
    expect(readdirSync(join(f.cacheRoot, "tool", "1.2.3"))).toEqual([PLATFORM]);

    const requests = f.registry.requests.length;
    expect(await ensurePinned(f.ref, f.options)).toEqual(installed);
    expect(resolvePinned(f.ref, f.options)).toEqual(installed);
    expect(f.registry.requests.length).toBe(requests);
  });

  it("is unsupported_platform for a platform without a record, before any request", async () => {
    const f = fixture(t.dir);
    const o = { ...f.options, platform: "darwin-x64" as const };
    expect(await ensurePinned(f.ref, o)).toMatchObject({
      ok: false,
      error: { kind: "unsupported_platform", message: expect.stringContaining("unverified") },
    });
    expect(f.registry.requests).toEqual([]);
  });

  it("never falls back to another installed version", async () => {
    const f = fixture(t.dir);
    const other = join(f.cacheRoot, "tool", "1.2.2", PLATFORM, "bin");
    mkdirSync(other, { recursive: true });
    writeFileSync(join(other, "tool"), "older", { mode: 0o755 });
    expect(resolvePinned(f.ref, f.options)).toMatchObject({
      ok: false,
      error: { kind: "missing" },
    });
  });
});

describe("integrity before extraction", () => {
  it("aborts on a tarball whose integrity differs from the pin, before a byte is extracted", async () => {
    // The tarball served is hostile: extracting it would fail as install_failed. A mismatch proves the
    // integrity check ran first and nothing reached the extractor.
    const served = packageTgz(FILES, [{ name: "package/link", type: "2", link: "../../outside" }]);
    const f = fixture(t.dir, { tgz: served, record: { tarballIntegrity: sriOf(packageTgz()) } });
    // The version document agrees with the pin, so the download happens and the bytes are checked.
    f.registry.publish("@example/tool-linux-x64@1.2.3", served, {
      integrity: sriOf(packageTgz()),
    });
    const logger = memoryLogger();
    const r = await installPinned(f.ref, { ...f.options, logger });
    expect(r).toMatchObject({
      ok: false,
      error: {
        kind: "mismatch",
        message: expect.stringContaining("the registry serves other bytes than the pin records"),
        file: "@example/tool-linux-x64@1.2.3 tarball",
        expected: sriOf(packageTgz()),
        found: sriOf(served),
      },
    });
    expect(f.registry.tarballs).toBe(1);
    expect(listTree(f.cacheRoot)).toEqual([]);
    expect(logger.lines).toContainEqual(
      expect.objectContaining({ level: "warn", event: "cli_pin.registry_mismatch" }),
    );
  });

  it("refuses before downloading when the registry states another integrity than the pin", async () => {
    const f = fixture(t.dir, { published: { integrity: sriOf(new Uint8Array([1])) } });
    expect(await installPinned(f.ref, f.options)).toMatchObject({
      ok: false,
      error: { kind: "mismatch", file: "@example/tool-linux-x64@1.2.3 dist.integrity" },
    });
    expect(f.registry.tarballs).toBe(0);
    expect(listTree(f.cacheRoot)).toEqual([]);
  });

  it.each([
    ["the version document is missing", { status: 404 }],
    ["the registry fails", { status: 503 }],
  ])("is install_failed when %s, leaving nothing", async (_name, published) => {
    const f = fixture(t.dir, { published });
    expect(await installPinned(f.ref, f.options)).toMatchObject({
      ok: false,
      error: { kind: "install_failed" },
    });
    expect(listTree(f.cacheRoot)).toEqual([]);
  });
});

describe("a file that differs leaves the cache untouched", () => {
  it.each([
    [
      "a changed file",
      { "lib/helper.txt": "a".repeat(64) },
      { file: "lib/helper.txt", expected: "a".repeat(64), found: sha256Of("helper\n") },
    ],
    [
      "a file the tarball lacks",
      { "lib/more.txt": "b".repeat(64) },
      { file: "lib/more.txt", expected: "b".repeat(64), found: "absent" },
    ],
  ])("%s", async (_name, filesPatch, failure) => {
    const f = fixture(t.dir, {
      record: { files: { ...recordFor("x@1.2.3", packageTgz()).files, ...filesPatch } },
    });
    // An earlier, unrelated platform install of the same version stays exactly as it is.
    const neighbour = join(f.cacheRoot, "tool", "1.2.3", "linux-arm64");
    mkdirSync(neighbour, { recursive: true });
    writeFileSync(join(neighbour, "keep"), "keep");
    const before = listTree(f.cacheRoot);
    expect(await installPinned(f.ref, f.options)).toMatchObject({
      ok: false,
      error: { kind: "mismatch", ...failure },
    });
    expect(listTree(f.cacheRoot)).toEqual(before);
  });

  it("refuses a file in the tarball the pin does not list", async () => {
    const files = { ...FILES, "extra.txt": { body: "extra" } };
    const tgz = packageTgz(files);
    const f = fixture(t.dir, { tgz });
    expect(await installPinned(f.ref, f.options)).toMatchObject({
      ok: false,
      error: { kind: "mismatch", file: "extra.txt", expected: "absent", found: "present" },
    });
    expect(listTree(f.cacheRoot)).toEqual([]);
  });

  it("refuses an entry the tarball does not mark executable", async () => {
    const files = { ...FILES, "bin/tool": { body: FILES["bin/tool"]?.body ?? "", mode: 0o644 } };
    const f = fixture(t.dir, { tgz: packageTgz(files) });
    expect(await installPinned(f.ref, f.options)).toMatchObject({
      ok: false,
      error: { kind: "mismatch", file: "bin/tool", expected: "executable" },
    });
    expect(listTree(f.cacheRoot)).toEqual([]);
  });
});

/** Installs the fixture, then changes the install. */
async function tampered(change: (dir: string) => void) {
  const f = fixture(t.dir);
  expect((await installPinned(f.ref, f.options)).ok).toBe(true);
  change(f.dir);
  return f;
}

describe("an installed tree that differs", () => {
  it.each([
    [
      "a changed file",
      (dir: string) => writeFileSync(join(dir, "lib", "helper.txt"), "changed"),
      { file: "lib/helper.txt", found: sha256Of("changed") },
    ],
    [
      "an extra file",
      (dir: string) => writeFileSync(join(dir, "lib", "added"), "x"),
      { file: "lib/added", expected: "absent", found: "present" },
    ],
    [
      "a link in place of a file",
      (dir: string) => symlinkSync("/bin/sh", join(dir, "lib", "linked")),
      { file: "lib/linked", found: "symlink" },
    ],
    [
      "an entry no longer executable",
      (dir: string) => chmodSync(join(dir, "bin", "tool"), 0o644),
      { file: "bin/tool", expected: "executable" },
    ],
  ])("is a mismatch for %s, never overwritten without force", async (_name, change, failure) => {
    const f = await tampered(change);
    const mismatch = { ok: false, error: { kind: "mismatch", ...failure } };
    expect(resolvePinned(f.ref, f.options)).toMatchObject(mismatch);
    const before = listTree(f.cacheRoot);
    const requests = f.registry.requests.length;
    expect(await ensurePinned(f.ref, f.options)).toMatchObject(mismatch);
    expect(await installPinned(f.ref, f.options)).toMatchObject(mismatch);
    expect(listTree(f.cacheRoot)).toEqual(before);
    expect(f.registry.requests.length).toBe(requests);
  });

  it("is quarantined beside a fresh install with force", async () => {
    const f = await tampered((dir) => writeFileSync(join(dir, "lib", "helper.txt"), "changed"));
    const clock = fakeClock({ now: 1_700_000_000_000 });
    const logger = memoryLogger();
    const r = await installPinned(f.ref, { ...f.options, clock, logger, force: true });
    expect(r.ok).toBe(true);
    expect(resolvePinned(f.ref, f.options).ok).toBe(true);
    const aside = join(f.cacheRoot, "tool", "1.2.3", `${PLATFORM}.corrupt-1700000000000`);
    expect(read(join(aside, "lib", "helper.txt"))).toBe("changed");
    expect(readdirSync(join(f.cacheRoot, "tool", "1.2.3")).toSorted()).toEqual([
      PLATFORM,
      `${PLATFORM}.corrupt-1700000000000`,
    ]);
    expect(logger.lines.map((l) => l.event)).toContain("cli_pin.quarantined");
  });

  it.skipIf(process.getuid?.() === 0)("names the file it cannot read", async () => {
    const f = await tampered((dir) => chmodSync(join(dir, "lib", "helper.txt"), 0o000));
    const helper = join(f.dir, "lib", "helper.txt");
    try {
      expect(resolvePinned(f.ref, f.options)).toMatchObject({
        ok: false,
        error: {
          kind: "mismatch",
          message: `${helper} cannot be read (EACCES)`,
          file: "lib/helper.txt",
          found: "EACCES",
        },
      });
    } finally {
      chmodSync(helper, 0o644);
    }
  });
});

describe("hostile tarballs", () => {
  const hostile: readonly [string, readonly TarMember[]][] = [
    ["a symlink", [{ name: "package/lib/link", type: "2", link: "../../../escape" }]],
    ["a hardlink", [{ name: "package/lib/hard", type: "1", link: "package/bin/tool" }]],
    ["a parent path", [{ name: "package/../../escape", body: "x" }]],
    ["an absolute path", [{ name: "/tmp/escape", body: "x" }]],
    ["a backslash", [{ name: "package\\..\\escape", body: "x" }]],
    ["a fifo", [{ name: "package/lib/fifo", type: "6" }]],
    ["a character device", [{ name: "package/lib/dev", type: "3" }]],
    ["a file at the top level", [{ name: "escape", body: "x" }]],
    ["the same path twice", [{ name: "package/lib/helper.txt", body: "again" }]],
    ["a file below a file", [{ name: "package/package.json/inner", body: "x" }]],
    ["a folder over a file", [{ name: "package/package.json/", type: "5" }]],
    ["a sparse file", [{ name: "package/lib/sparse", type: "S" }]],
  ];

  it.each(hostile)("refuses %s and writes nothing outside the stage", async (_name, extra) => {
    // The pin trusts this exact tarball (its integrity matches), so the extractor itself must refuse.
    const f = fixture(t.dir, { tgz: packageTgz(FILES, extra) });
    const r = await installPinned(f.ref, f.options);
    // The package reader's own refusal, not a file-system error a write happened to hit.
    expect(r).toMatchObject({
      ok: false,
      error: {
        kind: "install_failed",
        message: expect.stringContaining("the tarball is refused:"),
      },
    });
    expect(listTree(f.cacheRoot)).toEqual([]);
    expect(listTree(t.dir).filter((p) => p.includes("escape"))).toEqual([]);
  });

  it.each(hostile)("refuses %s when hashing a release", async (_name, extra) => {
    // hashRelease writes nothing, so no file-system error can stand in for the member rules.
    const f = fixture(t.dir, { tgz: packageTgz(FILES, extra) });
    expect(await hashRelease({ ref: f.ref, fetch: f.registry.fetch })).toMatchObject({
      ok: false,
      error: {
        kind: "install_failed",
        message: expect.stringContaining("the tarball is refused:"),
      },
    });
  });
});

describe("concurrent installers", () => {
  it("converge under the install lock: one download, the same tree for both", async () => {
    const { promise: gate, resolve: open } = Promise.withResolvers<void>();
    const f = fixture(t.dir, { published: { gate } });
    const first = installPinned(f.ref, f.options);
    const second = installPinned(f.ref, f.options);
    // The first holds the lock and is downloading; the second waits for it.
    await f.registry.tarballRequested;
    open();
    const [a, b] = await Promise.all([first, second]);
    expect(a).toEqual(b);
    expect(a.ok).toBe(true);
    expect(f.registry.tarballs).toBe(1);
    expect(readdirSync(join(f.cacheRoot, "tool", "1.2.3"))).toEqual([PLATFORM]);
  });

  it("gives contended at once with wait false, and when the signal ends the wait", async () => {
    const { promise: gate, resolve: open } = Promise.withResolvers<void>();
    const f = fixture(t.dir, { published: { gate } });
    const holder = installPinned(f.ref, f.options);
    await f.registry.tarballRequested;
    expect(
      await installPinned(f.ref, { ...f.options, lock: { ...f.options.lock, wait: false } }),
    ).toMatchObject({ ok: false, error: { kind: "contended" } });
    const controller = new AbortController();
    const waiting = installPinned(f.ref, {
      ...f.options,
      lock: { ...f.options.lock, signal: controller.signal },
    });
    controller.abort();
    expect(await waiting).toMatchObject({ ok: false, error: { kind: "contended" } });
    open();
    expect((await holder).ok).toBe(true);
  });
});

describe("one cache root, however it is spelled", () => {
  it.each([
    ["a trailing slash", (root: string) => `${root}/`],
    ["a doubled slash", (root: string) => root.replace(/\/cache$/, "//cache")],
    ["a dot segment", (root: string) => root.replace(/\/cache$/, "/./cache")],
    [
      "a linked root",
      (root: string) => {
        mkdirSync(root, { recursive: true });
        const link = `${root}-link`;
        symlinkSync(root, link);
        return link;
      },
    ],
  ])("shares one install lock with %s: one download", async (_name, spell) => {
    const { promise: gate, resolve: open } = Promise.withResolvers<void>();
    const f = fixture(t.dir, { published: { gate } });
    const other = { ...f.options, cacheRoot: spell(f.cacheRoot) };
    const first = installPinned(f.ref, f.options);
    await f.registry.tarballRequested;
    // The second spelling finds the lock held, whatever its spelling.
    expect(
      await installPinned(f.ref, { ...other, lock: { ...f.options.lock, wait: false } }),
    ).toMatchObject({ ok: false, error: { kind: "contended" } });
    const second = installPinned(f.ref, other);
    open();
    const [a, b] = await Promise.all([first, second]);
    expect(a.ok && b.ok).toBe(true);
    expect(f.registry.tarballs).toBe(1);
  });
});

describe("a stalled or cancelled install", () => {
  it("ends as install_failed when the signal aborts after the lock is taken, and frees the lock", async () => {
    const f = fixture(t.dir, { published: { gate: new Promise<void>(() => {}) } });
    const controller = new AbortController();
    const install = installPinned(f.ref, { ...f.options, signal: controller.signal });
    await f.registry.tarballRequested;
    controller.abort();
    expect(await install).toMatchObject({
      ok: false,
      error: { kind: "install_failed", message: expect.stringContaining("cancelled") },
    });
    expect(listTree(f.cacheRoot)).toEqual([]);
    const lock = tryAcquire({
      path: join(f.options.lock?.root ?? "", keySegment(f.cacheRoot), `tool@1.2.3@${PLATFORM}`),
      liveness: { mode: "pid" },
    });
    expect(lock.ok).toBe(true);
    if (lock.ok) lock.value.release();
  });

  it("carries the caller's abort reason into the failure's message", async () => {
    const f = fixture(t.dir, { published: { gate: new Promise<void>(() => {}) } });
    const controller = new AbortController();
    const install = installPinned(f.ref, { ...f.options, signal: controller.signal });
    await f.registry.tarballRequested;
    controller.abort("operator cancelled");
    expect(await install).toMatchObject({
      ok: false,
      error: {
        kind: "install_failed",
        message: expect.stringContaining("it was cancelled: operator cancelled"),
      },
    });
  });

  it("ends as install_failed when nothing arrives for stallMs", async () => {
    const f = fixture(t.dir, { published: { gate: new Promise<void>(() => {}) } });
    const clock = fakeClock({ now: 0 });
    const install = installPinned(f.ref, { ...f.options, clock, stallMs: 1000 });
    await f.registry.tarballRequested;
    await clock.advance(999);
    await clock.advance(1);
    expect(await install).toMatchObject({
      ok: false,
      error: { kind: "install_failed", message: expect.stringContaining("stalled") },
    });
    expect(listTree(f.cacheRoot)).toEqual([]);
  });

  it("refuses a tarball larger than the pin records, before the integrity check", async () => {
    const tgz = packageTgz();
    const f = fixture(t.dir, { tgz, record: { tarballSize: tgz.byteLength - 1 } });
    expect(await installPinned(f.ref, f.options)).toMatchObject({
      ok: false,
      error: { kind: "install_failed", message: expect.stringContaining("exceeds") },
    });
    expect(listTree(f.cacheRoot)).toEqual([]);
  });

  it("refuses a tarball URL on plain http to another host", async () => {
    const f = fixture(t.dir);
    const fake = fakeFetch();
    fake.on("GET", /./, () =>
      Response.json({ dist: { tarball: "http://mirror.example.org/tool.tgz" } }),
    );
    expect(await installPinned(f.ref, { ...f.options, fetch: fake.fetch })).toMatchObject({
      ok: false,
      error: {
        kind: "install_failed",
        message: expect.stringContaining(
          "names its tarball at http://mirror.example.org/tool.tgz, which is neither https nor http on a loopback host",
        ),
      },
    });
    expect(fake.requests.map((r) => r.url)).not.toContain("http://mirror.example.org/tool.tgz");
  });

  it("says a version document without dist.tarball has none", async () => {
    const f = fixture(t.dir);
    const fake = fakeFetch();
    fake.on("GET", /./, () => Response.json({ dist: {} }));
    expect(await installPinned(f.ref, { ...f.options, fetch: fake.fetch })).toMatchObject({
      ok: false,
      error: { kind: "install_failed", message: expect.stringMatching(/has no dist\.tarball$/) },
    });
  });
});

describe("integrity lists and odd member names", () => {
  it.each([
    ["the pinned sha512 among other hashes", (pinned: string) => `sha1-AAAA ${pinned}?opt`],
    ["no sha512 at all", () => "sha1-AAAA"],
  ])("accepts a registry integrity of %s", async (_name, stated) => {
    const f = fixture(t.dir);
    const pinned = f.pin.platforms[PLATFORM]?.tarballIntegrity ?? "";
    f.registry.publish("@example/tool-linux-x64@1.2.3", packageTgz(), {
      integrity: stated(pinned),
    });
    expect((await installPinned(f.ref, f.options)).ok).toBe(true);
  });

  it.each(["constructor", "__proto__", "toString"])(
    "reports a member named %s that the pin lacks as a mismatch with string details",
    async (name) => {
      const files = { ...FILES, [name]: { body: "x" } };
      const f = fixture(t.dir, {
        tgz: packageTgz(files),
        record: { files: recordFor("x@1.2.3", packageTgz()).files },
      });
      expect(await installPinned(f.ref, f.options)).toMatchObject({
        ok: false,
        error: { kind: "mismatch", file: name, expected: "absent", found: "present" },
      });
    },
  );

  it.each(["constructor", "__proto__"])(
    "hashes a member named %s into a pin that installs",
    async (name) => {
      const files = { ...FILES, [`lib/${name}`]: { body: "x" } };
      const tgz = packageTgz(files);
      const f = fixture(t.dir, { tgz });
      const hashed = await hashRelease({ ref: f.ref, fetch: f.registry.fetch });
      expect(hashed.ok && Object.keys(hashed.value[PLATFORM]?.files ?? {})).toContain(
        `lib/${name}`,
      );
      if (!hashed.ok) return;
      const ref = writePin(t.dir, { ...f.pin, platforms: hashed.value }, "rehashed");
      expect((await installPinned(ref, f.options)).ok).toBe(true);
    },
  );

  it("is unsupported_platform for a key that is no platform, from an untyped caller", () => {
    const f = fixture(t.dir);
    const options: unknown = { ...f.options, platform: "constructor" };
    const r: unknown = Reflect.apply(resolvePinned, undefined, [f.ref, options]);
    expect(r).toMatchObject({
      ok: false,
      error: { kind: "unsupported_platform" },
    });
  });
});

describe("folder modes", () => {
  let umask: number;
  beforeEach(() => {
    umask = process.umask(0o077);
  });
  afterEach(() => {
    process.umask(umask);
  });

  it("opens every folder it creates to 0o755, whatever the umask", async () => {
    const f = fixture(t.dir);
    expect((await installPinned(f.ref, f.options)).ok).toBe(true);
    for (const dir of [
      f.cacheRoot,
      join(f.cacheRoot, "tool"),
      join(f.cacheRoot, "tool", "1.2.3"),
      f.dir,
      join(f.dir, "bin"),
      join(f.dir, "lib"),
    ]) {
      expect(statSync(dir).mode & 0o777, dir).toBe(0o755);
    }
    expect(statSync(join(f.dir, "lib", "helper.txt")).mode & 0o777).toBe(0o644);
  });
});
