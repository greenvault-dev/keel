import { describe, expect, it } from "vitest";
import { readTar, type TarEntry, type TarReadOptions } from "../src/tar.ts";
import {
  gnuLongName,
  paxMember,
  type TarMember,
  tar,
  tarArchive,
  tarStream,
} from "../src/testing/tar.ts";

interface Seen {
  path: string;
  type: string;
  mode: number;
  link?: string;
  text: string;
}

/** Reads every entry, bodies as text, from a stream of small chunks. */
async function read(bytes: Uint8Array, o?: TarReadOptions & { chunk?: number }) {
  const seen: Seen[] = [];
  const result = await readTar(
    tarStream(bytes, o?.chunk ?? 100),
    async (e: TarEntry) => {
      const text = await new Response(e.body).text();
      seen.push({
        path: e.path,
        type: e.type,
        mode: e.mode,
        text,
        ...(e.linkTarget === undefined ? {} : { link: e.linkTarget }),
      });
    },
    o,
  );
  return { result, seen };
}

const failure = (r: Awaited<ReturnType<typeof read>>["result"]): string =>
  r.ok ? "ok" : r.error.kind === "unsafe_path" ? `unsafe_path ${r.error.reason}` : r.error.kind;

describe("readTar", () => {
  it("reads files with their mode and bodies across chunk boundaries", async () => {
    const big = "x".repeat(1_300);
    const { result, seen } = await read(
      tarArchive([
        { name: "package/", type: "5", mode: 0o755 },
        { name: "package/bin/tool", body: big, mode: 0o755 },
        { name: "package/readme", body: "hi" },
        { name: "package/empty" },
      ]),
      { chunk: 37 },
    );
    expect(result).toEqual({ ok: true, value: { entries: 4 } });
    expect(seen.map((s) => [s.path, s.type, s.mode.toString(8), s.text.length])).toEqual([
      ["package", "directory", "755", 0],
      ["package/bin/tool", "file", "755", 1_300],
      ["package/readme", "file", "644", 2],
      ["package/empty", "file", "644", 0],
    ]);
  });

  it("names entries by ustar prefix, pax path and GNU long name, and reads links", async () => {
    const long = `package/${"d".repeat(120)}/file.txt`;
    const { result, seen } = await read(
      tarArchive([
        { name: "index.js", prefix: "package/src", body: "a" },
        paxMember({ path: long }),
        { name: "cut-short", body: "b" },
        gnuLongName(`${long}-gnu`),
        { name: "cut-short", body: "c" },
        { name: "package/old-style", type: "\0", body: "d" },
        { name: "package/link", type: "2", link: "src/index.js" },
        gnuLongName(long, "K"),
        { name: "package/hard", type: "1", link: "ignored" },
        { name: "./", type: "5" },
      ]),
    );
    expect(result.ok).toBe(true);
    expect(seen.map((s) => `${s.path} ${s.type} ${s.link ?? s.text}`)).toEqual([
      "package/src/index.js file a",
      `${long} file b`,
      `${long}-gnu file c`,
      "package/old-style file d",
      "package/link symlink src/index.js",
      `package/hard hardlink ${long}`,
    ]);
  });

  it("streams a body in pieces no larger than the source's chunks", async () => {
    const size = 4 * 1024 * 1024;
    const archive = tarArchive([{ name: "big.bin", body: new Uint8Array(size) }]);
    let pieces = 0;
    let largest = 0;
    let total = 0;
    const result = await readTar(tarStream(archive, 65_536), async (e) => {
      for await (const part of e.body) {
        pieces += 1;
        largest = Math.max(largest, part.length);
        total += part.length;
      }
    });
    expect(result.ok).toBe(true);
    expect(total).toBe(size);
    expect(largest).toBeLessThanOrEqual(65_536);
    expect(pieces).toBeGreaterThan(60);
  });

  it("gunzips the source when asked", async () => {
    const gz = new Blob([tar({ "a.txt": "zipped" })])
      .stream()
      .pipeThrough(new CompressionStream("gzip"));
    const seen: string[] = [];
    const result = await readTar(
      gz,
      async (e) => {
        seen.push(`${e.path}=${await new Response(e.body).text()}`);
      },
      { gzip: true },
    );
    expect(result.ok).toBe(true);
    expect(seen).toEqual(["a.txt=zipped"]);
  });

  it("skips what a visitor leaves unread and stops when asked", async () => {
    const archive = tar({ a: "1".repeat(700), b: "2", c: "3" });
    const paths: string[] = [];
    const result = await readTar(tarStream(archive), (e) => {
      paths.push(e.path);
      return e.path === "b" ? "stop" : undefined;
    });
    expect(result).toEqual({ ok: true, value: { entries: 2 } });
    expect(paths).toEqual(["a", "b"]);
  });

  it.each<[string, TarMember[], string]>([
    ["an absolute path", [{ name: "/etc/passwd", body: "x" }], "unsafe_path absolute"],
    ["a parent segment", [{ name: "package/../../x", body: "x" }], "unsafe_path parent"],
    ["a drive letter", [{ name: "C:/x", body: "x" }], "unsafe_path absolute"],
    ["a backslash", [{ name: "a\\..\\x", body: "x" }], "unsafe_path backslash"],
    [
      "a pax path with ..",
      [paxMember({ path: "../x" }), { name: "ok", body: "x" }],
      "unsafe_path parent",
    ],
    [
      "a symlink to an absolute path",
      [{ name: "l", type: "2", link: "/etc" }],
      "unsafe_path absolute",
    ],
    [
      "a symlink climbing out",
      [{ name: "a/l", type: "2", link: "../../x" }],
      "unsafe_path link-escapes",
    ],
    [
      "a write through a symlink",
      [
        { name: "l", type: "2", link: "sub" },
        { name: "l/x", body: "x" },
      ],
      "unsafe_path through-link",
    ],
    [
      "a symlink resolved through an earlier one",
      [
        { name: "d/l", type: "2", link: ".." },
        { name: "e", type: "2", link: "d/l/.." },
      ],
      "unsafe_path through-link",
    ],
    ["a hardlink out of the root", [{ name: "h", type: "1", link: "../x" }], "unsafe_path parent"],
    ["a sparse file", [{ name: "s", type: "S" }], "unsupported"],
    ["a bad checksum", [{ name: "a", body: "x", badChecksum: true }], "malformed"],
    ["a body cut short", [{ name: "a", body: "x", size: 5_000 }], "malformed"],
    ["a malformed pax record", [{ name: "p", type: "x", body: "zz path=x\n" }], "malformed"],
  ])("refuses %s", async (_name, members, expected) => {
    const { result } = await read(tarArchive(members));
    expect(failure(result)).toBe(expected);
  });

  it("names the member and, for a refused link target, the target", async () => {
    const plain = (await read(tarArchive([{ name: "/etc/passwd", body: "x" }]))).result;
    expect(plain.ok ? undefined : plain.error).toMatchObject({
      kind: "unsafe_path",
      path: "/etc/passwd",
      reason: "absolute",
    });
    expect(plain.ok ? undefined : Object.hasOwn(plain.error, "target")).toBe(false);
    const sym = (await read(tarArchive([{ name: "pkg/lib/l", type: "2", link: "/etc/passwd" }])))
      .result;
    expect(sym.ok ? undefined : sym.error).toMatchObject({
      kind: "unsafe_path",
      path: "pkg/lib/l",
      target: "/etc/passwd",
      reason: "absolute",
      message: "refused link target of an archive member (absolute)",
    });
    const hard = (await read(tarArchive([{ name: "h", type: "1", link: "../x" }]))).result;
    expect(hard.ok ? undefined : hard.error).toMatchObject({
      kind: "unsafe_path",
      path: "h",
      target: "../x",
      reason: "parent",
    });
  });

  it("refuses a long-name header above maxHeaderBytes", async () => {
    const { result } = await read(
      tarArchive([gnuLongName("n".repeat(300)), { name: "x", body: "x" }]),
      { maxHeaderBytes: 256 },
    );
    expect(result.ok ? "ok" : result.error.kind).toBe("oversized");
  });

  it("refuses an archive cut inside a header, and accepts one that ends at a boundary", async () => {
    const whole = tar({ a: "x" });
    expect(failure((await read(whole.subarray(0, 300))).result)).toBe("malformed");
    expect((await read(whole.subarray(0, 1_024))).result).toEqual({
      ok: true,
      value: { entries: 1 },
    });
  });

  it("returns unreadable when the source fails, even under a visitor that rethrows", async () => {
    const archive = tar({ a: "x".repeat(2_000) });
    let sent = false;
    const source = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent) controller.error(new Error("connection reset"));
        else controller.enqueue(archive.subarray(0, 600));
        sent = true;
      },
    });
    const result = await readTar(source, async (e) => {
      await new Response(e.body).arrayBuffer();
    });
    expect(result.ok ? "ok" : result.error.kind).toBe("unreadable");
  });

  it("lets a throwing visitor reach the caller", async () => {
    await expect(
      readTar(tarStream(tar({ a: "x" })), () => {
        throw new Error("visitor bug");
      }),
    ).rejects.toThrow("visitor bug");
  });
});
