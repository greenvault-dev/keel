// Reading a packed package: a gzipped tar archive, given as a path or as its bytes, read in memory into its
// regular files through base's tar reader. Nothing is unpacked to disk and no program runs.
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { readTar } from "@keel-kit/base/tar";
import { err, ok, type Result } from "@keel-kit/result";
import { type GuardFailure, GuardFailures } from "./parse.ts";

/** A regular file of a tar archive: its path inside the archive, '/' separated, and its bytes. */
export interface TarEntry {
  readonly path: string;
  readonly bytes: Uint8Array;
}

/** The bytes as a stream of one chunk. */
function streamOf(bytes: Uint8Array): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
}

/**
 * The regular files of a gzipped tarball such as `pnpm pack` writes, in archive order, with their paths as
 * base's readTar normalises them (a packed package keeps its `package/` top folder). `source` is a path or the
 * tarball's bytes. Directories and links are skipped. A file that cannot be read, is not gzip, is not a whole
 * tar archive or is one readTar refuses (a path or link that leaves the archive, an unsupported member) fails
 * `unreadable`, with `label` as its path (default: the file name of a path, else "tarball").
 */
export async function readTarball(
  source: string | Uint8Array,
  o?: { readonly label?: string },
): Promise<Result<readonly TarEntry[], GuardFailure>> {
  const label = o?.label ?? (typeof source === "string" ? basename(source) : "tarball");
  const unreadable = (): Result<never, GuardFailure> =>
    err(GuardFailures.make("unreadable", `cannot read ${label}`, { path: label }));
  const entries: TarEntry[] = [];
  try {
    const bytes = typeof source === "string" ? readFileSync(source) : source;
    const read = await readTar(
      streamOf(bytes),
      async (entry) => {
        if (entry.type !== "file") return;
        entries.push({
          path: entry.path,
          bytes: new Uint8Array(await new Response(entry.body).arrayBuffer()),
        });
      },
      { gzip: true },
    );
    return read.ok ? ok(entries) : unreadable();
  } catch {
    return unreadable();
  }
}
