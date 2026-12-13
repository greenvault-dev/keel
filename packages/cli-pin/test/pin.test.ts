import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { isInvariantError } from "@keel-kit/result";
import { tempDir } from "@keel-kit/test-gate/vitest";
import { beforeEach, describe, expect, it } from "vitest";
import { currentPlatform, PinSchema, readPin } from "../src/index.ts";
import { parseSpec, versionMatches } from "../src/pin.ts";
import { packageTgz, REGISTRY, recordFor, writePin } from "./support/registry.ts";

const record = recordFor("@example/tool-linux-x64@1.2.3", packageTgz());
const valid = {
  tool: "tool",
  version: "1.2.3",
  registry: REGISTRY,
  upstream: { tag: "v1.2.3" },
  platforms: { "linux-x64": record },
  unverifiedPlatforms: ["darwin-x64"],
  artifacts: { "vendor/schema.json": "a".repeat(64) },
};

describe("PinSchema", () => {
  it("accepts a pin, defaulting the optional lists", () => {
    expect(PinSchema.parse(valid)).toEqual(valid);
    const { unverifiedPlatforms: _u, artifacts: _a, upstream: _up, ...bare } = valid;
    expect(PinSchema.parse(bare)).toEqual({ ...bare, unverifiedPlatforms: [], artifacts: {} });
  });

  const withRecord = (patch: object): object => ({
    ...valid,
    platforms: { "linux-x64": { ...record, ...patch } },
  });

  it.each([
    ["an upper-case tool", { ...valid, tool: "Tool" }],
    ["a tool with a slash", { ...valid, tool: "a/b" }],
    ["a range version", { ...valid, version: "^1.2.3" }],
    ["a prerelease version", { ...valid, version: "1.2.3-beta" }],
    ["a registry that is not http", { ...valid, registry: "file:///registry" }],
    ["an unknown platform", { ...valid, platforms: { "linux-x64-musl": record } }],
    ["an unknown key", { ...valid, extra: true }],
    ["a spec at another version", withRecord({ spec: "@example/tool-linux-x64@1.2.4" })],
    ["a spec without a version", withRecord({ spec: "@example/tool-linux-x64" })],
    ["an entry that is not a file", withRecord({ entry: "bin/other" })],
    ["a file key with ..", withRecord({ files: { "../escape": "a".repeat(64) } })],
    ["an absolute file key", withRecord({ files: { "/etc/passwd": "a".repeat(64) } })],
    ["a file key with a backslash", withRecord({ files: { "bin\\tool": "a".repeat(64) } })],
    ["an empty segment", withRecord({ files: { "bin//tool": "a".repeat(64) } })],
    ["a leading . segment", withRecord({ files: { "./tool": "a".repeat(64) } })],
    ["an inner . segment", withRecord({ files: { "bin/./tool": "a".repeat(64) } })],
    ["a NUL", withRecord({ files: { "bin/t\0ol": "a".repeat(64) } })],
    ["a trailing slash", withRecord({ files: { "bin/": "a".repeat(64) } })],
    ["an empty path", withRecord({ files: { "": "a".repeat(64) } })],
    ["a drive prefix", withRecord({ files: { "C:/tool": "a".repeat(64) } })],
    ["an entry with a . segment", withRecord({ entry: "./bin/tool" })],
    ["an entry with ..", withRecord({ entry: "../bin/tool" })],
    ["an artifact with a . segment", { ...valid, artifacts: { "vendor/./x": "a".repeat(64) } }],
    ["an artifact with a NUL", { ...valid, artifacts: { "vendor/x\0": "a".repeat(64) } }],
    ["an artifact with a trailing slash", { ...valid, artifacts: { "vendor/": "a".repeat(64) } }],
    ["the tool ..", { ...valid, tool: ".." }],
    ["the tool .", { ...valid, tool: "." }],
    ["an empty tool", { ...valid, tool: "" }],
    ["a registry on plain http", { ...valid, registry: "http://registry.example.org" }],
    ["a tarball size of zero", withRecord({ tarballSize: 0 })],
    ["a hash in upper case", withRecord({ files: { "bin/tool": "A".repeat(64) } })],
    ["a sha1 integrity", withRecord({ tarballIntegrity: "sha1-abc=" })],
    ["an artifact path with ..", { ...valid, artifacts: { "../x": "a".repeat(64) } }],
    ["an unverified platform with a record", { ...valid, unverifiedPlatforms: ["linux-x64"] }],
    [
      "an unverified platform twice",
      { ...valid, unverifiedPlatforms: ["darwin-x64", "darwin-x64"] },
    ],
  ])("refuses %s", (_name, pin) => {
    expect(PinSchema.safeParse(pin).success).toBe(false);
  });

  it("names the path rule and the key for a bad file or artifact path", () => {
    const r = PinSchema.safeParse({
      ...withRecord({ files: { "bin/tool": "a".repeat(64), "../escape": "a".repeat(64) } }),
      artifacts: { "/abs": "a".repeat(64) },
    });
    expect(r.error?.issues.map((i) => [i.path.join("."), i.message])).toEqual([
      ["platforms.linux-x64.files.../escape", `a relative '/' path without '..', not "../escape"`],
      ["artifacts./abs", `a relative '/' path without '..', not "/abs"`],
    ]);
  });

  it("does not echo an invalid version back as the one a spec must match", () => {
    const r = PinSchema.safeParse({ ...valid, version: "v1.2.3" });
    expect(r.error?.issues.map((i) => i.path.join("."))).toEqual(["version"]);
  });

  it.each([
    "http://localhost:4873",
    "http://127.0.0.1:4873/",
    "http://127.0.0.2:4873/",
    "http://[::1]:4873",
  ])("accepts a loopback mirror on plain http: %s", (registry) => {
    expect(PinSchema.safeParse({ ...valid, registry }).success).toBe(true);
  });

  it.each(["http://registry.example.com", "http://mirror.localhost:4873", "http://10.0.0.1:4873"])(
    "refuses plain http off loopback, or by a name only some resolvers map to it: %s",
    (registry) => {
      expect(PinSchema.safeParse({ ...valid, registry }).success).toBe(false);
    },
  );

  it("accepts a version suffix in the spec, as one npm name per release carries the platform", () => {
    const pin = withRecord({ spec: "@example/tool@1.2.3-linux-x64" });
    expect(PinSchema.safeParse(pin).success).toBe(true);
  });
});

describe("specs", () => {
  it.each([
    ["@scope/name@1.2.3", { name: "@scope/name", version: "1.2.3" }],
    ["name@1.2.3-linux-x64", { name: "name", version: "1.2.3-linux-x64" }],
    ["name", undefined],
    ["@scope/name", undefined],
    ["Name@1.2.3", undefined],
  ])("parseSpec(%s)", (spec, expected) => {
    expect(parseSpec(spec)).toEqual(expected);
  });

  it.each([
    ["1.2.3", true],
    ["1.2.3-linux-x64", true],
    ["1.2.30", false],
    ["1.2.3-", false],
    ["1.2.3-a/b", false],
  ])("versionMatches(%s, 1.2.3) is %s", (v, expected) => {
    expect(versionMatches(v, "1.2.3")).toBe(expected);
  });
});

describe("currentPlatform", () => {
  it.each([
    ["linux", "x64", "linux-x64"],
    ["linux", "arm64", "linux-arm64"],
    ["darwin", "arm64", "darwin-arm64"],
    ["darwin", "x64", "darwin-x64"],
    ["win32", "x64", undefined],
    ["linux", "ia32", undefined],
  ])("%s %s is %s", (platform, arch, expected) => {
    expect(currentPlatform({ platform, arch })).toBe(expected);
  });
});

describe("readPin", () => {
  let t: { dir: string };
  beforeEach((ctx) => {
    t = { dir: tempDir("cli-pin-", ctx) };
  });

  it("reads a pin file", () => {
    expect(readPin(writePin(t.dir, valid))).toEqual(valid);
  });

  it.each([
    ["missing", undefined],
    ["not JSON", "{"],
    ["malformed", JSON.stringify({ ...valid, version: "latest" })],
  ])("throws an InvariantError naming the file when it is %s", (_name, text) => {
    const file = join(t.dir, "pin.json");
    if (text !== undefined) writeFileSync(file, text);
    let thrown: unknown;
    try {
      readPin({ pinFile: pathToFileURL(file) });
    } catch (e) {
      thrown = e;
    }
    expect(isInvariantError(thrown)).toBe(true);
    expect(String(thrown)).toContain(file);
  });
});
