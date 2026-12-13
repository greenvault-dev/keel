import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { tryAcquire } from "@keel-kit/file-lock";
import { tempDir } from "@keel-kit/test-gate/vitest";
import { beforeEach, describe, expect, it } from "vitest";
import { type CliIo, EXIT, main, USAGE, USAGE_HINT } from "../src/bin/cli.ts";
import { lockPathOf } from "../src/cache.ts";
import { defaultLockRoot, PinSchema } from "../src/index.ts";
import { FILES, fixture, PLATFORM, packageTgz, recordFor, sha256Of } from "./support/registry.ts";

let t: { dir: string };
beforeEach((ctx) => {
  t = { dir: tempDir("cli-pin-", ctx) };
});

/** Runs main in-process against the fixture's registry and a home inside the temp folder. */
async function keelPin(
  argv: readonly string[],
  fetch?: CliIo["fetch"],
  cwd = t.dir,
  env: CliIo["env"] = {},
) {
  let out = "";
  let err = "";
  const code = await main(argv, {
    cwd,
    env: { HOME: join(t.dir, "home"), ...env },
    ...(fetch === undefined ? {} : { fetch }),
    out: (text) => {
      out += text;
    },
    err: (text) => {
      err += text;
    },
  });
  return { code, out, err };
}

describe("keel-pin", () => {
  it("ensures, prints the path, verifies, and prunes", async () => {
    const f = fixture(t.dir);
    const common = ["--from", "./backend", "--cache", "cache", "--platform", "linux-x64"];
    expect(await keelPin(["path", ...common])).toMatchObject({
      code: EXIT.failed,
      err: expect.stringMatching(/^keel-pin: missing: /),
    });
    const bin = `${join(f.dir, "bin", "tool")}\n`;
    expect(await keelPin(["ensure", ...common], f.registry.fetch)).toEqual({
      code: EXIT.ok,
      out: bin,
      err: "",
    });
    expect(await keelPin(["path", ...common])).toEqual({ code: EXIT.ok, out: bin, err: "" });
    expect(await keelPin(["verify", ...common])).toEqual({
      code: EXIT.ok,
      out: `ok ${bin}`,
      err: "",
    });
    expect(await keelPin(["prune", ...common])).toEqual({ code: EXIT.ok, out: "", err: "" });
    mkdirSync(join(t.dir, "cache", "tool", "1.2.2", "linux-x64"), { recursive: true });
    expect(await keelPin(["prune", ...common])).toEqual({
      code: EXIT.ok,
      out: `removed ${join(t.dir, "cache", "tool", "1.2.2")}\n`,
      err: "",
    });
    writeFileSync(join(f.dir, "lib", "helper.txt"), "changed");
    expect(await keelPin(["verify", ...common])).toMatchObject({
      code: EXIT.failed,
      err: expect.stringMatching(/^keel-pin: mismatch: lib\/helper.txt/),
    });
    expect(await keelPin(["ensure", "--force", ...common], f.registry.fetch)).toMatchObject({
      code: EXIT.ok,
      out: bin,
    });
  });

  it("prints the pin with fresh records for hash, at the given version", async () => {
    const f = fixture(t.dir);
    const r = await keelPin(
      ["hash", "--from", join(t.dir, "backend", "pin.json")],
      f.registry.fetch,
    );
    expect(r.code).toBe(EXIT.ok);
    expect(PinSchema.parse(JSON.parse(r.out))).toEqual(f.pin);
  });

  it.each([
    [["deploy", "--from", "./backend"]],
    [["path"]],
    [["path", "--from"]],
    [["path", "--from", "./backend", "--platform", "win32-x64"]],
    [["path", "--from", "./backend", "--force"]],
    [["ensure", "--from", "./backend", "--version", "1.2.3"]],
    [["hash", "--from", "./backend", "--version", "latest"]],
    [["hash", "--from", "./backend", "--cache", "cache"]],
    [["hash", "--from", "./backend", "--platform", "linux-x64"]],
    [["hash", "--from", "./backend", "--add", "darwin-x64"]],
    [["hash", "--from", "./backend", "--add", "win32-x64=@example/tool@1.2.3,bin/tool"]],
    [["path", "--from", "./backend", "--add", "darwin-x64=@example/tool@1.2.3,bin/tool"]],
    [["prune", "--from", "./backend", "--no-wait"]],
    [["ensure", "--from", "./backend", "--wait-ms", "soon"]],
    [["ensure", "--from", "./backend", "--no-wait", "--wait-ms", "5"]],
    [["ensure", "--from", "./backend", "--stall-ms", "0"]],
    [["prune", "--from", "./backend", "--stall-ms", "5"]],
    [["path", "--from", "./backend", "--upstream-tag", "v1"]],
    [["path", "--from", "./a", "--from", "./b"]],
    [["path", "--from", "./backend", "--colour"]],
  ])("exits 2 with the reason and a pointer to --help for %j", async (argv) => {
    fixture(t.dir);
    const r = await keelPin(argv);
    expect(r.code).toBe(EXIT.usage);
    expect(r.err).toMatch(new RegExp(`^keel-pin: [^\\n]+\\n${USAGE_HINT}\\n$`));
  });

  it("exits 2 when the pin file is missing or malformed", async () => {
    expect(await keelPin(["path", "--from", "./nowhere"])).toMatchObject({
      code: EXIT.usage,
      err: expect.stringContaining(
        "nowhere; a backend package lists pin.json in its package.json `files`",
      ),
    });
    expect(await keelPin(["path", "--from", "no-such-backend"])).toMatchObject({
      code: EXIT.usage,
      err: expect.stringContaining(
        "the package no-such-backend is not installed in any node_modules",
      ),
    });
    fixture(t.dir);
    writeFileSync(join(t.dir, "backend", "pin.json"), '{"tool":"Tool"}');
    expect(await keelPin(["path", "--from", "./backend"])).toMatchObject({
      code: EXIT.usage,
      err: expect.stringContaining("malformed"),
    });
  });

  it("prints the usage for --help", async () => {
    expect(await keelPin(["--help"])).toEqual({ code: EXIT.ok, out: `${USAGE}\n`, err: "" });
  });

  it("runs as a bin from source", () => {
    // One spawn: the bin file wires main to argv, the process streams and the exit code.
    fixture(t.dir);
    const bin = fileURLToPath(new URL("../src/bin/keel-pin.ts", import.meta.url));
    const run = spawnSync(
      process.execPath,
      ["--conditions=keel-source", bin, "path", "--from", "./backend", "--platform", "linux-x64"],
      {
        cwd: t.dir,
        env: { PATH: process.env["PATH"] ?? "", HOME: join(t.dir, "home") },
        encoding: "utf8",
      },
    );
    expect(run).toMatchObject({
      status: EXIT.failed,
      stdout: "",
      stderr: expect.stringContaining("keel-pin: missing:"),
    });
  });

  it("checks the backend's artifacts beside its pin, wherever it runs from", async () => {
    const body = '{"schema":1}\n';
    const f = fixture(t.dir, { pin: { artifacts: { "vendor/schema.json": sha256Of(body) } } });
    mkdirSync(join(t.dir, "backend", "vendor"));
    writeFileSync(join(t.dir, "backend", "vendor", "schema.json"), body);
    // The working folder is neither the backend's folder nor the cache.
    mkdirSync(join(t.dir, "elsewhere"));
    const common = ["--from", join(t.dir, "backend"), "--cache", join(t.dir, "cache")];
    const at = { cwd: join(t.dir, "elsewhere"), platform: ["--platform", "linux-x64"] };
    expect(
      await keelPin(["ensure", ...common, ...at.platform], f.registry.fetch, at.cwd),
    ).toMatchObject({ code: EXIT.ok });
    expect(await keelPin(["verify", ...common, ...at.platform], undefined, at.cwd)).toMatchObject({
      code: EXIT.ok,
    });
    writeFileSync(join(t.dir, "backend", "vendor", "schema.json"), "changed");
    expect(await keelPin(["verify", ...common, ...at.platform], undefined, at.cwd)).toMatchObject({
      code: EXIT.failed,
      err: expect.stringMatching(/^keel-pin: mismatch: vendor\/schema.json/),
    });
  });

  it("resolves --from as a package name, its pin beside its package.json", async () => {
    const f = fixture(t.dir);
    const pkg = join(t.dir, "node_modules", "@example", "backend");
    mkdirSync(pkg, { recursive: true });
    writeFileSync(join(pkg, "package.json"), '{"name":"@example/backend","version":"1.0.0"}');
    copyFileSync(join(t.dir, "backend", "pin.json"), join(pkg, "pin.json"));
    rmSync(join(t.dir, "backend"), { recursive: true });
    const common = ["--cache", "cache", "--platform", "linux-x64"];
    expect(
      await keelPin(["ensure", "--from", "@example/backend", ...common], f.registry.fetch),
    ).toMatchObject({ code: EXIT.ok, out: `${join(f.dir, "bin", "tool")}\n` });
    const second = join(t.dir, "node_modules", "@example", "second");
    mkdirSync(second);
    writeFileSync(join(second, "package.json"), '{"name":"@example/second","version":"1.0.0"}');
    writeFileSync(join(second, "pin.json"), JSON.stringify({ ...f.pin, tool: "second" }));
    expect(
      await keelPin(["ensure", "--from", "@example/second", ...common], f.registry.fetch),
    ).toMatchObject({ code: EXIT.ok });
    mkdirSync(join(t.dir, "cache", "tool", "1.0.0"));
    mkdirSync(join(t.dir, "cache", "second", "0.9.0"));
    const pruned = await keelPin([
      "prune",
      "--from",
      "@example/backend",
      "--from",
      "@example/second",
      ...common,
    ]);
    expect(pruned.code).toBe(EXIT.ok);
    expect(
      pruned.out
        .split("\n")
        .filter((l) => l !== "")
        .toSorted(),
    ).toEqual([
      `removed ${join(t.dir, "cache", "second", "0.9.0")}`,
      `removed ${join(t.dir, "cache", "tool", "1.0.0")}`,
    ]);
  });

  it("resolves --from as a package name whose exports map does not list ./package.json", async () => {
    const f = fixture(t.dir);
    const pkg = join(t.dir, "node_modules", "backend-x");
    mkdirSync(pkg, { recursive: true });
    writeFileSync(
      join(pkg, "package.json"),
      JSON.stringify({ name: "backend-x", version: "1.0.0", exports: { ".": "./index.js" } }),
    );
    copyFileSync(join(t.dir, "backend", "pin.json"), join(pkg, "pin.json"));
    const nested = join(t.dir, "app", "src");
    mkdirSync(nested, { recursive: true });
    expect(
      await keelPin(
        ["ensure", "--from", "backend-x", "--cache", "cache", "--platform", "linux-x64"],
        f.registry.fetch,
        nested,
      ),
    ).toMatchObject({
      code: EXIT.ok,
      out: `${join(nested, "cache", "tool", "1.2.3", "linux-x64", "bin", "tool")}\n`,
    });
  });

  it.each([
    ["backend-y", /^keel-pin: the package backend-y is not installed in any node_modules from /],
    [
      "backend/pin.json",
      /^keel-pin: --from backend\/pin\.json is neither a package name nor a path/,
    ],
    ["@scope/a/b", /^keel-pin: --from @scope\/a\/b is neither a package name nor a path/],
  ])("names why --from %s is not a backend", async (from, message) => {
    fixture(t.dir);
    expect(await keelPin(["path", "--from", from])).toMatchObject({
      code: EXIT.usage,
      err: expect.stringMatching(message),
    });
  });

  it("bumps the version for hash --version, dropping the old upstream and saying so", async () => {
    const f = fixture(t.dir, { pin: { upstream: { tag: "v1.2.3", commit: "abc" } } });
    const files = { ...FILES, "lib/helper.txt": { body: "helper 1.3.0\n" } };
    const next = packageTgz(files);
    f.registry.publish("@example/tool-linux-x64@1.3.0", next);
    const r = await keelPin(
      ["hash", "--from", "./backend", "--version", "1.3.0"],
      f.registry.fetch,
    );
    expect(r.code).toBe(EXIT.ok);
    expect(r.err).toContain("the old upstream is dropped");
    const { upstream: _u, ...rest } = f.pin;
    expect(PinSchema.parse(JSON.parse(r.out))).toEqual({
      ...rest,
      version: "1.3.0",
      platforms: { [PLATFORM]: recordFor("@example/tool-linux-x64@1.3.0", next, files) },
    });
    const tagged = await keelPin(
      ["hash", "--from", "./backend", "--version", "1.3.0", "--upstream-tag", "v1.3.0"],
      f.registry.fetch,
    );
    expect(JSON.parse(tagged.out)).toMatchObject({ version: "1.3.0", upstream: { tag: "v1.3.0" } });
  });

  it("adds a platform for hash --add, taking it off the unverified list", async () => {
    const f = fixture(t.dir);
    const tgz = packageTgz();
    f.registry.publish("@example/tool-darwin-x64@1.2.3", tgz);
    const r = await keelPin(
      [
        "hash",
        "--from",
        "./backend",
        "--add",
        "darwin-x64=@example/tool-darwin-x64@1.2.3,bin/tool",
      ],
      f.registry.fetch,
    );
    expect(r.code).toBe(EXIT.ok);
    const pin = PinSchema.parse(JSON.parse(r.out));
    expect(pin.unverifiedPlatforms).toEqual([]);
    expect(pin.platforms["darwin-x64"]).toEqual(recordFor("@example/tool-darwin-x64@1.2.3", tgz));
  });

  it("makes a first pin from one without records, by hash --add", async () => {
    const f = fixture(t.dir);
    const tgz = packageTgz();
    f.registry.publish("@example/tool-darwin-x64@1.2.3", tgz);
    const pinFile = join(t.dir, "first.pin.json");
    writeFileSync(
      pinFile,
      JSON.stringify({ tool: "tool", version: "1.2.3", registry: f.pin.registry, platforms: {} }),
    );
    const r = await keelPin(
      [
        "hash",
        "--from",
        "./first.pin.json",
        "--add",
        "darwin-x64=@example/tool-darwin-x64@1.2.3,bin/tool",
      ],
      f.registry.fetch,
    );
    expect(r).toMatchObject({ code: EXIT.ok, err: "" });
    expect(PinSchema.parse(JSON.parse(r.out)).platforms).toEqual({
      "darwin-x64": recordFor("@example/tool-darwin-x64@1.2.3", tgz),
    });
  });

  it("gives contended for ensure --no-wait while another installer holds the lock", async () => {
    const f = fixture(t.dir);
    const lock = tryAcquire({
      path: lockPathOf(
        { lock: { root: defaultLockRoot({}, join(t.dir, "home")) } },
        join(t.dir, "cache"),
        "tool",
        "1.2.3",
        PLATFORM,
      ),
      liveness: { mode: "pid" },
    });
    expect(lock.ok).toBe(true);
    const argv = ["ensure", "--from", "./backend", "--cache", "cache", "--platform", PLATFORM];
    expect(await keelPin([...argv, "--no-wait"], f.registry.fetch)).toMatchObject({
      code: EXIT.failed,
      err: expect.stringMatching(
        new RegExp(
          `^keel-pin: contended: .* lock ${join(t.dir, "home")}.*pid ${String(process.pid)}`,
        ),
      ),
    });
    expect(await keelPin([...argv, "--wait-ms", "0"], f.registry.fetch)).toMatchObject({
      code: EXIT.failed,
      err: expect.stringMatching(/^keel-pin: contended: /),
    });
    if (lock.ok) lock.value.release();
  });

  it("exits 2 naming a --from path the process cannot read", async () => {
    fixture(t.dir);
    const locked = join(t.dir, "locked");
    mkdirSync(join(locked, "backend"), { recursive: true });
    chmodSync(locked, 0o000);
    try {
      for (const from of [join(locked, "backend"), join(locked, "backend", "pin.json")]) {
        expect(await keelPin(["path", "--from", from])).toMatchObject({
          code: EXIT.usage,
          err: expect.stringContaining("cannot read"),
        });
      }
    } finally {
      chmodSync(locked, 0o755);
    }
  });
});

describe("keel-pin and its environment", () => {
  it("ends a download that delivers nothing for --stall-ms", async () => {
    const f = fixture(t.dir, { published: { gate: new Promise<void>(() => {}) } });
    const argv = ["ensure", "--from", "./backend", "--cache", "cache", "--platform", PLATFORM];
    expect(await keelPin([...argv, "--stall-ms", "20"], f.registry.fetch)).toMatchObject({
      code: EXIT.failed,
      err: expect.stringContaining("it stalled: nothing arrived for 20 ms"),
    });
  });

  it("says a relative KEEL_STATE_HOME is ignored", async () => {
    const f = fixture(t.dir);
    const argv = ["ensure", "--from", "./backend", "--cache", "cache", "--platform", PLATFORM];
    const r = await keelPin(argv, f.registry.fetch, t.dir, { KEEL_STATE_HOME: "state" });
    expect(r).toMatchObject({
      code: EXIT.ok,
      err: "keel-pin: KEEL_STATE_HOME=state is ignored: it is read only when absolute\n",
    });
  });

  it("prints what prune skipped because an installer holds its lock", async () => {
    const f = fixture(t.dir);
    const common = ["--from", "./backend", "--cache", "cache", "--platform", PLATFORM];
    expect((await keelPin(["ensure", ...common], f.registry.fetch)).code).toBe(EXIT.ok);
    const old = join(t.dir, "cache", "tool", "1.2.2");
    mkdirSync(join(old, PLATFORM), { recursive: true });
    const lock = tryAcquire({
      path: lockPathOf(
        { lock: { root: defaultLockRoot({}, join(t.dir, "home")) } },
        join(t.dir, "cache"),
        "tool",
        "1.2.2",
        "linux-arm64",
      ),
      liveness: { mode: "pid" },
    });
    expect(lock.ok).toBe(true);
    expect(await keelPin(["prune", ...common])).toEqual({
      code: EXIT.ok,
      out: `skipped ${old} (an installer holds its lock; prune again later)\n`,
      err: "",
    });
    if (lock.ok) lock.value.release();
  });
});
