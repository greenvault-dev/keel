import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { gnuLongName, paxMember, tar, tarArchive } from "@keel-kit/base/testing/tar";
import { afterEach, describe, expect, it } from "vitest";
import { readTarball, type TarEntry } from "../src/tarball.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const listing = (entries: readonly TarEntry[]): string[] =>
  entries.map((e) => `${e.path}=${new TextDecoder().decode(e.bytes)}`);

const kindAndPath = (read: Awaited<ReturnType<typeof readTarball>>): string =>
  read.ok ? "ok" : `${read.error.kind} ${read.error.path}`;

describe("readTarball", () => {
  it("reads the regular files of a gzipped archive, from a path or from bytes", async () => {
    const bytes = gzipSync(tar({ "package/package.json": "{}", "package/dist/index.js": "x" }));
    const dir = mkdtempSync(join(tmpdir(), "guards-tarball-"));
    dirs.push(dir);
    const file = join(dir, "pkg-1.0.0.tgz");
    writeFileSync(file, bytes);
    const expected = ["package/package.json={}", "package/dist/index.js=x"];
    const fromPath = await readTarball(file);
    const fromBytes = await readTarball(new Uint8Array(bytes));
    expect(fromPath.ok && listing(fromPath.value)).toEqual(expected);
    expect(fromBytes.ok && listing(fromBytes.value)).toEqual(expected);
  });

  it("names files by ustar prefix, pax path and GNU long name, and skips what is not a file", async () => {
    const long = `package/${"d".repeat(120)}/file.txt`;
    const archive = tarArchive([
      { name: "package/", type: "5" },
      { name: "index.js", prefix: "package/src", body: "a" },
      paxMember({ path: long }),
      { name: "cut-short", body: "b" },
      gnuLongName(`${long}-gnu`),
      { name: "cut-short", body: "c" },
      { name: "package/link", type: "2", link: "src/index.js" },
      { name: "package/old-style", type: "\0", body: "d" },
    ]);
    const read = await readTarball(new Uint8Array(gzipSync(archive)));
    expect(read.ok && listing(read.value)).toEqual([
      "package/src/index.js=a",
      `${long}=b`,
      `${long}-gnu=c`,
      "package/old-style=d",
    ]);
  });

  it("fails unreadable for input that is not a whole, safe gzipped archive", async () => {
    const whole = tar({ "package/a.txt": "x".repeat(600) });
    for (const [label, bytes] of [
      ["not gzip", new TextEncoder().encode("not a tarball")],
      ["cut short", new Uint8Array(gzipSync(whole.subarray(0, 700)))],
      ["leaves the archive", new Uint8Array(gzipSync(tar({ "../escape.txt": "x" })))],
    ] as const) {
      expect(kindAndPath(await readTarball(bytes, { label }))).toBe(`unreadable ${label}`);
    }
    const missing = await readTarball(join(tmpdir(), "no-such-dir", "gone.tgz"));
    expect(kindAndPath(missing)).toBe("unreadable gone.tgz");
  });
});
