// The members of an npm package tarball as cli-pin accepts them, read with base's streaming tar reader.
// One set of rules for installing and for hashing a release, so a pin never records what cannot install.
import { readTar, type TarEntry } from "@keel-kit/base/tar";
import { err, ok, type Result } from "@keel-kit/result";
import { type PinFailure, PinFailures } from "./failures.ts";

/** One regular file of the package: its path with the archive’s shared top folder (usually `package/`) removed. */
export interface PackageFile {
  readonly path: string;
  /** 0o755 when the archive gives any execute bit, else 0o644. Nothing else of the archive's mode is kept. */
  readonly mode: number;
  readonly size: number;
  readonly body: ReadableStream<Uint8Array>;
}

const hostile = (message: string, cause?: unknown): PinFailure =>
  PinFailures.make("install_failed", `the tarball is refused: ${message}`, {}, cause);

/** The archive's top folder of a member (`package` for `package/bin/tool`), and the path below it. */
function split(entry: TarEntry): { readonly top: string; readonly path: string | undefined } {
  const slash = entry.path.indexOf("/");
  return slash < 0
    ? { top: entry.path, path: undefined }
    : { top: entry.path.slice(0, slash), path: entry.path.slice(slash + 1) };
}

/**
 * Reads a gzipped package tarball and hands each regular file to `onFile`, in archive order. Folders are
 * implied by file paths and need no entry. The package folder is the first member's top folder (npm
 * writes `package/`; some packages use another name), and every member must lie in it. Refused, ending
 * the read: a link, device or fifo; a file at the archive's top level; a member in another top folder
 * (`other/file` beside `package/`); the same path twice; a file where a folder is (or the other way round); and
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
  let root: string | undefined;
  /** The member's path below the package folder, or a refusal when it lies in another top folder. */
  const inside = (entry: TarEntry): Result<string | undefined, PinFailure> => {
    const { top, path } = split(entry);
    root ??= top;
    return top === root
      ? ok(path)
      : err(hostile(`${entry.path} is outside the package folder ${root}/`));
  };
  const read = await readTar(
    gzipped,
    async (entry) => {
      if (entry.type === "directory") {
        const placed = inside(entry);
        if (!placed.ok) {
          stopped = placed.error;
          return "stop";
        }
        const path = placed.value;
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
      const placed = inside(entry);
      if (!placed.ok) {
        stopped = placed.error;
        return "stop";
      }
      const path = placed.value;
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
  if (!read.ok) {
    // base/tar's message gives the reason; the member, and a refused link target, are in the failure.
    const at =
      read.error.kind !== "unsafe_path"
        ? ""
        : read.error.target === undefined
          ? `: ${read.error.path}`
          : `: ${read.error.path} -> ${read.error.target}`;
    return err(hostile(`${read.error.message}${at}`, read.error));
  }
  return ok();
}
