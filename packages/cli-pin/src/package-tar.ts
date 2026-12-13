// The members of an npm package tarball as cli-pin accepts them, read with base's streaming tar reader.
// One set of rules for installing and for hashing a release, so a pin never records what cannot install.
import { readTar, type TarEntry } from "@keel-kit/base/tar";
import { err, ok, type Result } from "@keel-kit/result";
import { type PinFailure, PinFailures } from "./failures.ts";

/** One regular file of the package: its path with the first segment (`package/`) removed. */
export interface PackageFile {
  readonly path: string;
  /** 0o755 when the archive gives any execute bit, else 0o644. Nothing else of the archive's mode is kept. */
  readonly mode: number;
  readonly size: number;
  readonly body: ReadableStream<Uint8Array>;
}

const hostile = (message: string, cause?: unknown): PinFailure =>
  PinFailures.make("install_failed", `the tarball is refused: ${message}`, {}, cause);

/** The path below the package's root folder; undefined for the root itself. */
function below(entry: TarEntry): string | undefined {
  const slash = entry.path.indexOf("/");
  return slash < 0 ? undefined : entry.path.slice(slash + 1);
}

/**
 * Reads a gzipped package tarball and hands each regular file to `onFile`, in archive order. Folders are
 * implied by file paths and need no entry. Refused, ending the read: a link, device or fifo; a file at the
 * archive's top level; the same path twice; a file where a folder is (or the other way round); and
 * everything base/tar refuses (absolute or `..` paths, a cut or malformed archive). `onFile` may end the
 * read with a failure of its own.
 */
export async function readPackage(
  gzipped: ReadableStream<Uint8Array>,
  onFile: (file: PackageFile) => Promise<PinFailure | undefined>,
): Promise<Result<void, PinFailure>> {
  const files = new Set<string>();
  const folders = new Set<string>();
  let stopped: PinFailure | undefined;
  const read = await readTar(
    gzipped,
    async (entry) => {
      if (entry.type === "directory") {
        const path = below(entry);
        if (path !== undefined && files.has(path)) {
          stopped = hostile(`${path} appears as a file and a folder`);
          return "stop";
        }
        return undefined;
      }
      if (entry.type !== "file") {
        stopped = hostile(`${entry.path} is a ${entry.type}; only files and folders install`);
        return "stop";
      }
      const path = below(entry);
      if (path === undefined || path === "") {
        stopped = hostile(`${entry.path} is outside the package folder`);
        return "stop";
      }
      if (files.has(path) || folders.has(path)) {
        stopped = hostile(`${path} appears twice, or as a file and a folder`);
        return "stop";
      }
      const parts = path.split("/");
      for (let i = 1; i < parts.length; i++) {
        const folder = parts.slice(0, i).join("/");
        if (files.has(folder)) {
          stopped = hostile(`${path} lies below the file ${folder}`);
          return "stop";
        }
        folders.add(folder);
      }
      files.add(path);
      const mode = (entry.mode & 0o111) === 0 ? 0o644 : 0o755;
      stopped = await onFile({ path, mode, size: entry.size, body: entry.body });
      return stopped === undefined ? undefined : "stop";
    },
    { gzip: true },
  );
  if (stopped !== undefined) return err(stopped);
  if (!read.ok) return err(hostile(read.error.message, read.error));
  return ok();
}
