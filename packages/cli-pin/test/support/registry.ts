// A fake npm registry on base's fake fetch, small package tarballs built in memory, and pins over them.
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";
import { type FakeFetch, fakeFetch } from "@keel-kit/base/testing/fetch";
import { type TarMember, tarArchive, tarStream } from "@keel-kit/base/testing/tar";
import type { CacheOptions, Pin, PinRef, Platform, PlatformPin } from "../../src/index.ts";

export const REGISTRY = "https://registry.example.org";
export const PLATFORM: Platform = "linux-x64";

/** A file of a fixture package: its body and mode (default 0o644). */
export interface PkgFile {
  readonly body: string;
  readonly mode?: number;
}

/** The files of the fixture CLI: an executable entry and two companions. */
export const FILES: Readonly<Record<string, PkgFile>> = {
  "bin/tool": { body: "#!/bin/sh\necho tool 1.2.3\n", mode: 0o755 },
  "lib/helper.txt": { body: "helper\n" },
  "package.json": { body: '{"name":"tool","version":"1.2.3"}\n' },
};

export const sha256Of = (body: string | Uint8Array): string =>
  createHash("sha256").update(body).digest("hex");
export const sriOf = (bytes: Uint8Array): string =>
  `sha512-${createHash("sha512").update(bytes).digest("base64")}`;

/** A gzipped package tarball: each file under `package/`, then any extra members as written. */
export function packageTgz(
  files: Readonly<Record<string, PkgFile>> = FILES,
  extra: readonly TarMember[] = [],
): Uint8Array {
  const members: TarMember[] = Object.entries(files).map(([path, f]) => ({
    name: `package/${path}`,
    body: f.body,
    mode: f.mode ?? 0o644,
  }));
  return new Uint8Array(gzipSync(tarArchive([...members, ...extra])));
}

/** The record of a platform: the tarball's integrity and the given files' hashes. */
export function recordFor(
  spec: string,
  tgz: Uint8Array,
  files: Readonly<Record<string, PkgFile>> = FILES,
  entry = "bin/tool",
): PlatformPin {
  return {
    spec,
    entry,
    tarballIntegrity: sriOf(tgz),
    tarballSize: tgz.byteLength,
    files: Object.fromEntries(Object.entries(files).map(([p, f]) => [p, sha256Of(f.body)])),
  };
}

export interface Published {
  readonly integrity?: string | null;
  /** The tarball response waits for this. */
  readonly gate?: Promise<void>;
  /** Answer the version document with this status instead. */
  readonly status?: number;
}

export interface FakeRegistry {
  readonly fetch: FakeFetch["fetch"];
  readonly requests: FakeFetch["requests"];
  /** How many tarball downloads were answered. */
  readonly tarballs: number;
  /** Settles when a tarball is first requested: an installer reaches it only under its lock. */
  readonly tarballRequested: Promise<void>;
  publish(spec: string, tgz: Uint8Array, o?: Published): void;
}

/** A registry answering GET <name %2f>/<version> with a version document, and the tarball it names. */
export function fakeRegistry(): FakeRegistry {
  const fake = fakeFetch();
  let tarballs = 0;
  const requested = Promise.withResolvers<void>();
  return {
    fetch: fake.fetch,
    get requests() {
      return fake.requests;
    },
    get tarballs() {
      return tarballs;
    },
    tarballRequested: requested.promise,
    publish(spec, tgz, o = {}) {
      const at = spec.lastIndexOf("@");
      const name = spec.slice(0, at);
      const version = spec.slice(at + 1);
      const base = name.split("/").at(-1) ?? name;
      const tarball = `/${name}/-/${base}-${version}.tgz`;
      const integrity = o.integrity === undefined ? sriOf(tgz) : o.integrity;
      fake.on("GET", `/${name.replace("/", "%2f")}/${version}`, () =>
        o.status === undefined
          ? Response.json({
              name,
              version,
              dist: {
                tarball: `${REGISTRY}${tarball}`,
                ...(integrity === null ? {} : { integrity }),
              },
            })
          : new Response("not found", { status: o.status }),
      );
      fake.on("GET", tarball, async () => {
        tarballs += 1;
        requested.resolve();
        await o.gate;
        return new Response(tarStream(tgz, 4096));
      });
    },
  };
}

/** A temporary folder under TMPDIR, removed by the returned cleanup. */
export function tempDir(): { dir: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "cli-pin-"));
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

/** Writes a pin file into `<dir>/<name>/pin.json` and returns its ref. */
export function writePin(dir: string, pin: unknown, name = "backend"): PinRef {
  const folder = join(dir, name);
  mkdirSync(folder, { recursive: true });
  const file = join(folder, "pin.json");
  writeFileSync(file, JSON.stringify(pin, null, 2));
  return { pinFile: pathToFileURL(file) };
}

export interface Fixture {
  readonly root: string;
  readonly ref: PinRef;
  readonly pin: Pin;
  readonly registry: FakeRegistry;
  readonly cacheRoot: string;
  /** Options for linux-x64, the fake registry, a temp cache root and lock root, quick lock polls. */
  readonly options: CacheOptions;
  /** `<cacheRoot>/tool/1.2.3/linux-x64` */
  readonly dir: string;
}

/**
 * A pin of tool 1.2.3 for linux-x64 over `tgz` (default the fixture package), published on a fresh fake
 * registry, with `record` overriding fields of the platform record.
 */
export function fixture(
  root: string,
  o: {
    readonly tgz?: Uint8Array;
    readonly record?: Partial<PlatformPin>;
    readonly published?: Published;
    readonly pin?: Partial<Pin>;
  } = {},
): Fixture {
  const spec = "@example/tool-linux-x64@1.2.3";
  const tgz = o.tgz ?? packageTgz();
  const pin: Pin = {
    tool: "tool",
    version: "1.2.3",
    registry: REGISTRY,
    platforms: { [PLATFORM]: { ...recordFor(spec, tgz), ...o.record } },
    unverifiedPlatforms: ["darwin-x64"],
    artifacts: {},
    ...o.pin,
  };
  const registry = fakeRegistry();
  registry.publish(spec, tgz, o.published);
  const cacheRoot = join(root, "cache");
  return {
    root,
    ref: writePin(root, pin),
    pin,
    registry,
    cacheRoot,
    options: {
      cacheRoot,
      platform: PLATFORM,
      fetch: registry.fetch,
      lock: { root: join(root, "locks"), pollMs: 5 },
    },
    dir: join(cacheRoot, "tool", "1.2.3", PLATFORM),
  };
}
