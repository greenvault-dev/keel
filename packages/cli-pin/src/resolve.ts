// Resolving an install: synchronous, no network, every file hashed against the pin.
import { type Dirent, lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { errorCode } from "@keel-kit/base";
import { err, ok, type Result } from "@keel-kit/result";
import { type CacheOptions, type Layout, layoutOf } from "./cache.ts";
import { ABSENT, type PinFailure, PinFailures, PRESENT } from "./failures.ts";
import { sha256FileSync } from "./hash.ts";
import { type PinRef, readPin } from "./pin.ts";

/** A resolved install. */
export interface Installed {
  /** The absolute path of the binary to run. */
  readonly bin: string;
  /** The install folder: `<cacheRoot>/<tool>/<version>/<platform>`. */
  readonly dir: string;
  readonly version: string;
}

const mismatch = (file: string, expected: string, found: string): PinFailure =>
  PinFailures.make("mismatch", `${file}: expected ${expected}, found ${found}`, {
    file,
    expected,
    found,
  });

/** What the file system calls an entry that is neither a file nor a folder. */
function kindOf(d: Dirent): string {
  if (d.isSymbolicLink()) return "symlink";
  if (d.isDirectory()) return "directory";
  if (d.isFile()) return "file";
  return "special file";
}

/**
 * Lists every regular file under dir as '/' paths, never following a link. Anything that is neither a file
 * nor a folder is a mismatch: an install holds files and folders only.
 */
function listFiles(dir: string): Result<string[], PinFailure> {
  const files: string[] = [];
  const walk = (abs: string, rel: string): PinFailure | undefined => {
    for (const d of readdirSync(abs, { withFileTypes: true })) {
      const path = rel === "" ? d.name : `${rel}/${d.name}`;
      if (d.isDirectory()) {
        const failed = walk(join(abs, d.name), path);
        if (failed !== undefined) return failed;
      } else if (d.isFile()) files.push(path);
      else return mismatch(path, "a regular file or nothing", kindOf(d));
    }
    return undefined;
  };
  const failed = walk(dir, "");
  return failed === undefined ? ok(files.toSorted()) : err(failed);
}

/** Read and execute for owner, group and others: what an install gives the entry. */
const EVERY_USER = 0o555;
const modeText = (mode: number): string => `0${(mode & 0o777).toString(8).padStart(3, "0")}`;

/**
 * Checks the tree at `dir` against the record: the same set of files, each with its hash, the entry
 * readable and executable by every user. Reports the first difference, cheap checks before hashing.
 */
export function verifyTree(
  dir: string,
  files: Readonly<Record<string, string>>,
  entry: string,
): Result<void, PinFailure> {
  const listed = listFiles(dir);
  if (!listed.ok) return listed;
  const present = new Set(listed.value);
  const expected = Object.keys(files).toSorted();
  const absent = expected.find((f) => !present.has(f));
  if (absent !== undefined) return err(mismatch(absent, files[absent] ?? PRESENT, ABSENT));
  const extra = listed.value.find((f) => !Object.hasOwn(files, f));
  if (extra !== undefined) return err(mismatch(extra, ABSENT, PRESENT));
  const entryMode = lstatSync(join(dir, entry)).mode;
  if ((entryMode & 0o111) === 0) return err(mismatch(entry, "executable", "not executable"));
  if ((entryMode & EVERY_USER) !== EVERY_USER) {
    // The install opens the entry to every user; a tree changed to one user's alone runs for nobody else.
    return err(
      PinFailures.make(
        "mismatch",
        `${entry}: expected executable by every user (0755), found mode ${modeText(entryMode)}`,
        { file: entry, expected: "executable", found: `mode ${modeText(entryMode)}` },
      ),
    );
  }
  for (const file of expected) {
    const want = files[file] ?? PRESENT;
    let found: string;
    try {
      found = sha256FileSync(join(dir, file));
    } catch (e) {
      return err(unreadable(join(dir, file), file, want, e));
    }
    if (found !== want) return err(mismatch(file, want, found));
  }
  return ok();
}

/** A file the process may not read, or one changing underneath: named by its path. */
const unreadable = (path: string, file: string, expected: string, e: unknown): PinFailure =>
  PinFailures.make(
    "mismatch",
    `${path} cannot be read (${errorCode(e) ?? "unknown"})`,
    { file, expected, found: errorCode(e) ?? "unreadable" },
    e,
  );

/** Whether a mismatch is a linked tool or version folder, which force must not install through. */
export const isLinkedFolder = (f: PinFailure): boolean =>
  f.kind === "mismatch" && f.found === "symlink" && f.file.startsWith("..");

/** Resolves the install of a layout. Shared by resolvePinned and the installer's checks under its lock. */
export function resolveLayout(layout: Layout, version: string): Result<Installed, PinFailure> {
  const { dir, record } = layout;
  try {
    // The tool and version folders are the cache's own: a link there puts the install somewhere else.
    for (const [folder, file] of [
      [layout.toolDir, "../.."],
      [layout.versionDir, ".."],
    ] as const) {
      if (lstatSync(folder, { throwIfNoEntry: false })?.isSymbolicLink() === true) {
        return err(
          PinFailures.make(
            "mismatch",
            `${folder} is a symlink; the cache's tool and version folders are real folders (force does not replace a link: remove it)`,
            { file, expected: "directory", found: "symlink" },
          ),
        );
      }
    }
    const stat = lstatSync(dir, { throwIfNoEntry: false });
    if (stat === undefined) {
      return err(PinFailures.make("missing", `nothing is installed at ${dir}`));
    }
    if (!stat.isDirectory()) {
      return err(mismatch(".", "directory", stat.isSymbolicLink() ? "symlink" : "file"));
    }
    const checked = verifyTree(dir, record.files, record.entry);
    if (!checked.ok) return checked;
  } catch (e) {
    // A folder the process may not list, or a tree changing underneath: the install cannot be trusted.
    return err(unreadable(dir, ".", "readable", e));
  }
  return ok({ bin: join(dir, record.entry), dir, version });
}

/**
 * The installed CLI of the pin, checked file by file: `missing` when nothing is installed, `mismatch` for
 * the first file that differs (or an extra file, a link, a non-executable entry), `unsupported_platform`
 * when the pin has no record for the platform. Synchronous; never reaches the network, never falls back to
 * another version or to PATH. Throws only for a malformed pin file.
 */
export function resolvePinned(ref: PinRef, o: CacheOptions = {}): Result<Installed, PinFailure> {
  const pin = readPin(ref);
  const layout = layoutOf(pin, o);
  if (!layout.ok) return layout;
  return resolveLayout(layout.value, pin.version);
}

/**
 * Checks the files a backend package ships beside its pin (`artifacts`), each resolved against `root`,
 * the package's root folder as a file URL.
 */
export function verifyArtifacts(ref: PinRef, root: URL): Result<void, PinFailure> {
  const pin = readPin(ref);
  // Joined as a path, not resolved as a URL: '#', '?' or '%' in a file name stay part of the name.
  const base = fileURLToPath(root);
  for (const [file, want] of Object.entries(pin.artifacts).toSorted(([a], [b]) =>
    a.localeCompare(b),
  )) {
    const path = join(base, ...file.split("/"));
    let found: string;
    try {
      const stat = lstatSync(path, { throwIfNoEntry: false });
      if (stat === undefined || !stat.isFile()) {
        return err(mismatch(file, want, stat === undefined ? ABSENT : "not a regular file"));
      }
      found = sha256FileSync(path);
    } catch (e) {
      return err(unreadable(path, file, want, e));
    }
    if (found !== want) return err(mismatch(file, want, found));
  }
  return ok();
}

export { mismatch };
