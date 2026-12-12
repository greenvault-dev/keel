// Reading a packed package: a gzipped tar archive, given as a path or as its bytes, read in memory into its
// regular files. Nothing is unpacked to disk and no program runs.
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { gunzipSync } from "node:zlib";
import { err, ok, type Result } from "@keel-kit/result";
import { type GuardFailure, GuardFailures } from "./parse.ts";

/** A regular file of a tar archive: its path inside the archive, '/' separated, and its bytes. */
export interface TarEntry {
  readonly path: string;
  readonly bytes: Uint8Array;
}

/** The regular-file entries of a tar archive. Handles ustar prefixes, pax `path` records and GNU long names. */
function tarEntries(tar: Uint8Array): TarEntry[] | undefined {
  const entries: TarEntry[] = [];
  const text = (from: number, length: number): string => {
    const slice = tar.subarray(from, from + length);
    const nul = slice.indexOf(0);
    return new TextDecoder().decode(nul < 0 ? slice : slice.subarray(0, nul));
  };
  let offset = 0;
  let nextPath: string | undefined;
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every((b) => b === 0)) break;
    const size = Number.parseInt(text(offset + 124, 12).trim() || "0", 8);
    if (!Number.isFinite(size) || size < 0) return undefined;
    const type = String.fromCharCode(header[156] ?? 0);
    const prefix = text(offset + 345, 155);
    const name = text(offset, 100);
    const body = tar.subarray(offset + 512, offset + 512 + size);
    if (body.length < size) return undefined;
    if (type === "x") {
      const pax = new TextDecoder().decode(body);
      const match = /\d+ path=([^\n]*)\n/.exec(pax);
      if (match?.[1] !== undefined) nextPath = match[1];
    } else if (type === "L") {
      nextPath = new TextDecoder().decode(body).replace(/\0.*$/s, "");
    } else {
      if (type === "0" || type === "\0") {
        entries.push({
          path: nextPath ?? (prefix === "" ? name : `${prefix}/${name}`),
          bytes: body,
        });
      }
      nextPath = undefined;
    }
    offset += 512 + Math.ceil(size / 512) * 512;
  }
  return entries;
}

/**
 * The regular files of a gzipped tarball such as `pnpm pack` writes, in archive order, with their paths as the
 * archive holds them (a packed package keeps its `package/` top folder). `source` is a path or the tarball's
 * bytes. A file that cannot be read, is not gzip or is not a whole tar archive fails `unreadable`, with `label`
 * as its path (default: the file name of a path, else "tarball").
 */
export function readTarball(
  source: string | Uint8Array,
  o?: { readonly label?: string },
): Result<readonly TarEntry[], GuardFailure> {
  const label = o?.label ?? (typeof source === "string" ? basename(source) : "tarball");
  let entries: TarEntry[] | undefined;
  try {
    entries = tarEntries(gunzipSync(typeof source === "string" ? readFileSync(source) : source));
  } catch {
    entries = undefined;
  }
  if (entries === undefined)
    return err(GuardFailures.make("unreadable", `cannot read ${label}`, { path: label }));
  return ok(entries);
}
