import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import { readTarball, type TarEntry } from "../src/tarball.ts";
import { tar, tarArchive } from "./tar.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const listing = (entries: readonly TarEntry[]): string[] =>
  entries.map((e) => `${e.path}=${new TextDecoder().decode(e.bytes)}`);

describe("readTarball", () => {
  it("reads the regular files of a gzipped archive, from a path or from bytes", () => {
    const bytes = gzipSync(tar({ "package/package.json": "{}", "package/dist/index.js": "x" }));
    const dir = mkdtempSync(join(tmpdir(), "guards-tarball-"));
    dirs.push(dir);
    const file = join(dir, "pkg-1.0.0.tgz");
    writeFileSync(file, bytes);
    const expected = ["package/package.json={}", "package/dist/index.js=x"];
    const fromPath = readTarball(file);
    const fromBytes = readTarball(new Uint8Array(bytes));
    expect(fromPath.ok && listing(fromPath.value)).toEqual(expected);
    expect(fromBytes.ok && listing(fromBytes.value)).toEqual(expected);
  });

  it("names files by ustar prefix, pax path and GNU long name, and skips what is not a file", () => {
    const long = `package/${"d".repeat(120)}/file.txt`;
    const archive = tarArchive([
      { name: "package/", type: "5" },
      { name: "index.js", prefix: "package/src", body: "a" },
      { name: "PaxHeader", type: "x", body: `${long.length + 9} path=${long}\n` },
      { name: "cut-short", body: "b" },
      { name: "././@LongLink", type: "L", body: `${long}-gnu\0` },
      { name: "cut-short", body: "c" },
      { name: "package/link", type: "2" },
      { name: "package/old-style", type: "\0", body: "d" },
    ]);
    const read = readTarball(new Uint8Array(gzipSync(archive)));
    expect(read.ok && listing(read.value)).toEqual([
      "package/src/index.js=a",
      `${long}=b`,
      `${long}-gnu=c`,
      "package/old-style=d",
    ]);
  });

  it("fails unreadable for input that is not a whole gzipped archive", () => {
    const whole = tar({ "package/a.txt": "x".repeat(600) });
    for (const [label, bytes] of [
      ["not gzip", new TextEncoder().encode("not a tarball")],
      ["cut short", new Uint8Array(gzipSync(whole.subarray(0, 700)))],
    ] as const) {
      const read = readTarball(bytes, { label });
      expect(read.ok ? "ok" : `${read.error.kind} ${read.error.path}`).toBe(`unreadable ${label}`);
    }
    const missing = readTarball(join(tmpdir(), "no-such-dir", "gone.tgz"));
    expect(missing.ok ? "ok" : `${missing.error.kind} ${missing.error.path}`).toBe(
      "unreadable gone.tgz",
    );
  });
});
