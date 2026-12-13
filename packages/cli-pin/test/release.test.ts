import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tempDir } from "@keel-kit/test-gate/vitest";
import { beforeEach, describe, expect, it } from "vitest";
import { hashRelease, verifyArtifacts } from "../src/index.ts";
import {
  FILES,
  fixture,
  packageTgz,
  recordFor,
  sha256Of,
  sriOf,
  writePin,
} from "./support/registry.ts";

let t: { dir: string };
beforeEach((ctx) => {
  t = { dir: tempDir("cli-pin-", ctx) };
});

describe("hashRelease", () => {
  it("re-hashes the pinned release into the same records", async () => {
    const f = fixture(t.dir);
    expect(await hashRelease({ ref: f.ref, fetch: f.registry.fetch })).toEqual({
      ok: true,
      value: f.pin.platforms,
    });
  });

  it("bumps each spec to the new version, keeping the npm name and suffix, and adds a platform", async () => {
    const f = fixture(t.dir, { record: { spec: "@example/tool@1.2.3-linux-x64" } });
    const files = { ...FILES, "lib/helper.txt": { body: "helper 1.3.0\n" } };
    const next = packageTgz(files);
    const arm = packageTgz({ ...files, "lib/arm.txt": { body: "arm" } });
    f.registry.publish("@example/tool@1.3.0-linux-x64", next);
    f.registry.publish("@example/tool-darwin-arm64@1.3.0", arm);
    const r = await hashRelease({
      ref: f.ref,
      version: "1.3.0",
      add: { "darwin-arm64": { spec: "@example/tool-darwin-arm64@1.2.3", entry: "bin/tool" } },
      fetch: f.registry.fetch,
    });
    expect(r).toEqual({
      ok: true,
      value: {
        "linux-x64": recordFor("@example/tool@1.3.0-linux-x64", next, files),
        "darwin-arm64": recordFor("@example/tool-darwin-arm64@1.3.0", arm, {
          ...files,
          "lib/arm.txt": { body: "arm" },
        }),
      },
    });
  });

  it("refuses bytes that disagree with the registry's integrity", async () => {
    const f = fixture(t.dir, { published: { integrity: sriOf(new Uint8Array([7])) } });
    expect(await hashRelease({ ref: f.ref, fetch: f.registry.fetch })).toMatchObject({
      ok: false,
      error: { kind: "mismatch", expected: sriOf(new Uint8Array([7])), found: sriOf(packageTgz()) },
    });
  });

  it.each([
    ["absent", { "lib/helper.txt": { body: "x" } }, "absent"],
    ["not executable", { ...FILES, "bin/tool": { body: "x", mode: 0o644 } }, "not executable"],
  ])("refuses a release whose entry is %s", async (_name, files, found) => {
    const tgz = packageTgz(files);
    const f = fixture(t.dir, { tgz });
    expect(await hashRelease({ ref: f.ref, fetch: f.registry.fetch })).toMatchObject({
      ok: false,
      error: { kind: "mismatch", file: "bin/tool", found },
    });
  });

  it("names the platform and spec of a wrong entry and lists the package's executables", async () => {
    const files = {
      "vendor/arm/bin/tool": { body: "native", mode: 0o755 },
      "vendor/arm/bin/helper": { body: "native helper", mode: 0o755 },
      "package.json": { body: "{}" },
    };
    const f = fixture(t.dir, { tgz: packageTgz(files) });
    const r = await hashRelease({ ref: f.ref, fetch: f.registry.fetch });
    expect(r).toMatchObject({
      ok: false,
      error: { kind: "mismatch", file: "bin/tool", expected: "present", found: "absent" },
    });
    expect(r.ok ? "" : r.error.message).toBe(
      `bin/tool: expected present, found absent in ${f.pin.platforms["linux-x64"]?.spec ?? ""} for linux-x64; the package's executable files: vendor/arm/bin/helper, vendor/arm/bin/tool`,
    );
  });

  it("says that a script shipped without an execute bit is not a native binary", async () => {
    const files = { ...FILES, "bin/tool": { body: "#!/usr/bin/env node\n", mode: 0o644 } };
    const f = fixture(t.dir, { tgz: packageTgz(files) });
    const r = await hashRelease({ ref: f.ref, fetch: f.registry.fetch });
    expect(r.ok ? "" : r.error.message).toMatch(
      /cli-pin pins native binaries.*; the package has no executable file$/,
    );
  });

  it("refuses a release with a link, as an install would", async () => {
    const tgz = packageTgz(FILES, [{ name: "package/lib/link", type: "2", link: "helper.txt" }]);
    const f = fixture(t.dir, { tgz });
    expect(await hashRelease({ ref: f.ref, fetch: f.registry.fetch })).toMatchObject({
      ok: false,
      error: { kind: "install_failed" },
    });
  });
});

describe("verifyArtifacts", () => {
  const body = '{"schema":1}\n';
  function backend(artifacts: Record<string, string>) {
    const f = fixture(t.dir);
    const ref = writePin(t.dir, { ...f.pin, artifacts }, "with-artifacts");
    const root = new URL(".", ref.pinFile);
    mkdirSync(join(t.dir, "with-artifacts", "vendor", "1.2.3"), { recursive: true });
    writeFileSync(join(t.dir, "with-artifacts", "vendor", "1.2.3", "schema #1.json"), body);
    return { ref, root };
  }

  it("passes when every artifact hashes as pinned", () => {
    const { ref, root } = backend({ "vendor/1.2.3/schema #1.json": sha256Of(body) });
    expect(verifyArtifacts(ref, root)).toEqual({ ok: true, value: undefined });
  });

  it.each([
    ["changed", { "vendor/1.2.3/schema #1.json": "c".repeat(64) }, sha256Of(body)],
    ["absent", { "vendor/1.2.3/gone.json": "c".repeat(64) }, "absent"],
  ])("is a mismatch for an artifact %s", (_name, artifacts, found) => {
    const { ref, root } = backend(artifacts);
    expect(verifyArtifacts(ref, root)).toMatchObject({
      ok: false,
      error: { kind: "mismatch", expected: "c".repeat(64), found },
    });
  });
});
