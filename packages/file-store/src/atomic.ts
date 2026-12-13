// Atomic file replacement: a temp file in the target's own directory, its mode set before it goes
// live, optionally fsynced, then renamed over the target. Readers see the whole old file or the
// whole new one. Every side effect on the file goes through the AtomicFs seam, so a test can fail
// any step and check what is left behind.
import {
  chmodSync,
  closeSync,
  fsyncSync,
  linkSync,
  mkdirSync,
  openSync,
  renameSync,
  rmSync,
  writeSync,
} from "node:fs";
import { chmod, mkdir, open, rename, rm, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { type Clock, errorCode, randomToken, systemRandom } from "@keel-kit/base";
import {
  attempt,
  defineFailures,
  err,
  type FailureOf,
  type Failures,
  InvariantError,
  isInvariantError,
  ok,
  type Result,
} from "@keel-kit/result";
import { z } from "zod";

/** What stat reports about a file: enough to tell one written version from the next. */
export interface FileStat {
  mtimeMs: number;
  size: number;
  ino: number;
}

/**
 * The side effects of an atomic write. nodeAtomicFs is the real one; faultyFs in
 * `./testing/atomic-fs` wraps it to fail a chosen step.
 */
export interface AtomicFs {
  /** Creates p exclusively (it must not exist) with mode, writes d, and fsyncs the file when asked. */
  writeFile(p: string, d: string | Uint8Array, mode: number, fsync: boolean): Promise<void>;
  /** Sets the exact mode of p. */
  chmod(p: string, m: number): Promise<void>;
  /** Renames a over b, replacing b. */
  rename(a: string, b: string): Promise<void>;
  /** Removes p; a missing p is not an error. */
  unlink(p: string): Promise<void>;
  /** Creates d and its missing parents with mode m; an existing directory is left as it is. */
  mkdir(d: string, m?: number): Promise<void>;
  /** The file's stat, or undefined when it does not exist. */
  stat(p: string): Promise<FileStat | undefined>;
}

const mkdirOptions = (m: number | undefined): { recursive: true; mode?: number } =>
  m === undefined ? { recursive: true } : { recursive: true, mode: m };

/**
 * A recursive mkdir throws EEXIST only when d itself exists as something other than a directory,
 * and ENOTDIR when a parent does. Both mean the same thing to a caller, so both report ENOTDIR,
 * as node:fs and file-lock do for a file in the way.
 */
function notDirectory(d: string, thrown: unknown): unknown {
  if (errorCode(thrown) !== "EEXIST") return thrown;
  return Object.assign(new Error(`ENOTDIR: not a directory, mkdir '${d}'`, { cause: thrown }), {
    code: "ENOTDIR",
    syscall: "mkdir",
    path: d,
  });
}

export const nodeAtomicFs: AtomicFs = {
  async writeFile(p, d, mode, fsync) {
    const handle = await open(p, "wx", mode);
    try {
      await handle.writeFile(d);
      if (fsync) await handle.sync();
    } finally {
      await handle.close();
    }
  },
  chmod: (p, m) => chmod(p, m),
  rename: (a, b) => rename(a, b),
  unlink: (p) => rm(p, { force: true }),
  async mkdir(d, m) {
    try {
      await mkdir(d, mkdirOptions(m));
    } catch (thrown) {
      throw notDirectory(d, thrown);
    }
  },
  async stat(p) {
    try {
      const s = await stat(p);
      return { mtimeMs: s.mtimeMs, size: s.size, ino: s.ino };
    } catch (thrown) {
      if (errorCode(thrown) === "ENOENT") return undefined;
      throw thrown;
    }
  },
};

export interface AtomicWriteOptions {
  /**
   * The file's exact mode, set on the temp before the rename. Default 0o600: a write never makes a
   * file more readable than asked, even when the caller names no mode.
   */
  mode?: number;
  /** fsync the temp before the rename and the directory after it. Default false. */
  fsync?: boolean;
  /** Create missing parent directories. Default true. */
  mkdir?: boolean;
  /** The mode of directories created by mkdir. Default 0o700. */
  dirMode?: number;
  /**
   * Runs with the temp fully staged, just before the rename. A throw aborts the write: the temp is
   * removed, the target stays as it was, and the throw reaches the caller.
   */
  beforeRename?(): void | Promise<void>;
}

export const FILE_STEPS = ["write", "chmod", "rename", "mkdir"] as const;
export type FileStep = (typeof FILE_STEPS)[number];

/** io: the step that failed, the platform's error code, and the target file's path for every step. */
export const FileFailures: Failures<{
  io: { step: "write" | "chmod" | "rename" | "mkdir"; code: string; path: string };
}> = defineFailures({
  io: z.object({ step: z.enum(FILE_STEPS), code: z.string(), path: z.string() }),
});
export type FileFailure = FailureOf<typeof FileFailures>;

/** The default mode of a written file and of a created directory. */
export const DEFAULT_FILE_MODE = 0o600;
export const DEFAULT_DIR_MODE = 0o700;

export function ioFailure(step: FileStep, path: string, thrown: unknown): FileFailure {
  const code = errorCode(thrown) ?? "unknown";
  return FileFailures.make("io", `${step} failed (${code})`, { step, code, path }, thrown);
}

let tempSeq = 0;

/**
 * A temp path beside path, unique per call: the pid separates processes, the counter writers in one
 * process, and the random part a pid reused after a crash. It is created exclusively, so it is never
 * another writer's half-written file.
 */
function tempPathFor(path: string): string {
  tempSeq += 1;
  const tag = `${String(process.pid)}-${String(tempSeq)}-${randomToken(systemRandom, 6)}`;
  return join(dirname(path), `.${basename(path)}.${tag}.tmp`);
}

/** Best effort: makes a rename in dir durable. A platform that cannot fsync a directory skips it. */
export async function fsyncDir(dir: string): Promise<void> {
  try {
    const handle = await open(dir, "r");
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
  } catch {
    // The rename has landed; durability of the directory entry is all that is uncertain.
  }
}

function fsyncDirSync(dir: string): void {
  try {
    const fd = openSync(dir, "r");
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  } catch {
    // As in fsyncDir.
  }
}

/**
 * The one write path inside the package. staged runs after chmod with the temp path and returns
 * false to abort without a failure (jsonDocument's compare-and-swap); it resolves to whether the
 * rename happened.
 */
export async function replaceFile(
  path: string,
  data: string | Uint8Array,
  o: AtomicWriteOptions,
  fs: AtomicFs,
  staged?: (temp: string) => Promise<boolean>,
): Promise<Result<boolean, FileFailure>> {
  const mode = o.mode ?? DEFAULT_FILE_MODE;
  const fsync = o.fsync === true;
  const dir = dirname(path);
  if (o.mkdir !== false) {
    const made = await attempt(
      () => fs.mkdir(dir, o.dirMode ?? DEFAULT_DIR_MODE),
      (thrown) => ioFailure("mkdir", path, thrown),
    );
    if (!made.ok) return made;
  }
  const temp = tempPathFor(path);
  let renamed = false;
  try {
    const steps: readonly [FileStep, () => Promise<void>][] = [
      ["write", () => fs.writeFile(temp, data, mode, fsync)],
      ["chmod", () => fs.chmod(temp, mode)],
    ];
    for (const [step, run] of steps) {
      const done = await attempt(run, (thrown) => ioFailure(step, path, thrown));
      if (!done.ok) return done;
    }
    if (o.beforeRename !== undefined) await o.beforeRename();
    if (staged !== undefined && !(await staged(temp))) return ok(false);
    const moved = await attempt(
      () => fs.rename(temp, path),
      (thrown) => ioFailure("rename", path, thrown),
    );
    if (!moved.ok) return moved;
    renamed = true;
  } finally {
    // A temp that cannot be removed is litter, not a second failure.
    if (!renamed) await fs.unlink(temp).catch(() => undefined);
  }
  if (fsync) await fsyncDir(dir);
  return ok(true);
}

/** Replaces path with data atomically. A failure leaves the old file as it was and no temp behind. */
export async function writeFileAtomic(
  path: string,
  data: string | Uint8Array,
  o: AtomicWriteOptions = {},
  fs: AtomicFs = nodeAtomicFs,
): Promise<Result<void, FileFailure>> {
  const written = await replaceFile(path, data, o, fs);
  return written.ok ? ok() : written;
}

function syncStep(step: FileStep, path: string, run: () => void): Result<void, FileFailure> {
  try {
    run();
    return ok();
  } catch (thrown) {
    if (isInvariantError(thrown)) throw thrown;
    return err(ioFailure(step, path, thrown));
  }
}

/** The synchronous writeFileAtomic, on node:fs directly. beforeRename must not return a promise. */
export function writeFileAtomicSync(
  path: string,
  data: string | Uint8Array,
  o: AtomicWriteOptions = {},
): Result<void, FileFailure> {
  const mode = o.mode ?? DEFAULT_FILE_MODE;
  const dir = dirname(path);
  if (o.mkdir !== false) {
    const made = syncStep("mkdir", path, () => {
      try {
        mkdirSync(dir, mkdirOptions(o.dirMode ?? DEFAULT_DIR_MODE));
      } catch (thrown) {
        throw notDirectory(dir, thrown);
      }
    });
    if (!made.ok) return made;
  }
  const temp = tempPathFor(path);
  let renamed = false;
  try {
    const wrote = syncStep("write", path, () => {
      const fd = openSync(temp, "wx", mode);
      try {
        const bytes = typeof data === "string" ? Buffer.from(data) : data;
        let at = 0;
        while (at < bytes.length) at += writeSync(fd, bytes, at, bytes.length - at);
        if (o.fsync === true) fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
    });
    if (!wrote.ok) return wrote;
    const modeSet = syncStep("chmod", path, () => chmodSync(temp, mode));
    if (!modeSet.ok) return modeSet;
    const hook = o.beforeRename?.();
    if (hook !== undefined) {
      // A promise cannot be awaited here; letting it float would race the rename.
      void hook.catch(() => undefined);
      throw new InvariantError("writeFileAtomicSync: beforeRename returned a promise");
    }
    const moved = syncStep("rename", path, () => renameSync(temp, path));
    if (!moved.ok) return moved;
    renamed = true;
  } finally {
    if (!renamed) {
      try {
        rmSync(temp, { force: true });
      } catch {
        // Litter, not a second failure.
      }
    }
  }
  if (o.fsync === true) fsyncDirSync(dir);
  return ok();
}

/** Link errors that mean the file system has no hard links; create falls back to an exclusive create. */
const NO_HARD_LINKS: ReadonlySet<string> = new Set(["EPERM", "ENOTSUP", "EOPNOTSUPP"]);

/**
 * Creates path with data unless a file is already there: `created`, or `exists` with the file left as it
 * was. The file appears whole or not at all: the temp is staged with its exact mode and hard-linked into
 * place, and the link fails when the path exists, so two creators never both win. On a file system without
 * hard links it falls back to an exclusive create of the file itself, which a reader may see half-written.
 * Options as writeFileAtomicSync, without beforeRename; a failed link is the `rename` step.
 */
export function createFileAtomicSync(
  path: string,
  data: string | Uint8Array,
  o: Omit<AtomicWriteOptions, "beforeRename"> = {},
): Result<"created" | "exists", FileFailure> {
  const mode = o.mode ?? DEFAULT_FILE_MODE;
  const dir = dirname(path);
  if (o.mkdir !== false) {
    const made = syncStep("mkdir", path, () => {
      try {
        mkdirSync(dir, mkdirOptions(o.dirMode ?? DEFAULT_DIR_MODE));
      } catch (thrown) {
        throw notDirectory(dir, thrown);
      }
    });
    if (!made.ok) return made;
  }
  const bytes = typeof data === "string" ? Buffer.from(data) : data;
  const writeAll = (target: string): void => {
    const fd = openSync(target, "wx", mode);
    try {
      let at = 0;
      while (at < bytes.length) at += writeSync(fd, bytes, at, bytes.length - at);
      if (o.fsync === true) fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  };
  const temp = tempPathFor(path);
  try {
    const wrote = syncStep("write", path, () => writeAll(temp));
    if (!wrote.ok) return wrote;
    const modeSet = syncStep("chmod", path, () => chmodSync(temp, mode));
    if (!modeSet.ok) return modeSet;
    let linked: "created" | "exists" | "no_links";
    try {
      linkSync(temp, path);
      linked = "created";
    } catch (thrown) {
      const code = errorCode(thrown);
      if (code === "EEXIST") linked = "exists";
      else if (code !== undefined && NO_HARD_LINKS.has(code)) linked = "no_links";
      else return err(ioFailure("rename", path, thrown));
    }
    if (linked === "no_links") {
      try {
        writeAll(path);
        linked = "created";
      } catch (thrown) {
        if (errorCode(thrown) !== "EEXIST") return err(ioFailure("write", path, thrown));
        linked = "exists";
      }
    }
    if (linked === "created" && o.fsync === true) fsyncDirSync(dir);
    return ok(linked);
  } finally {
    try {
      rmSync(temp, { force: true });
    } catch {
      // Litter, not a second failure.
    }
  }
}

// More quarantined copies of one file in one millisecond than this means something loops.
const MAX_ASIDE = 1000;

/**
 * Moves an unreadable file aside to `<path>.corrupt-<ms>` (with `-<n>` added when that name is
 * taken), so the next write starts clean and the bytes stay for a person to inspect. Returns the
 * new path, or null when the file could not be moved, for example because it is already gone.
 */
export async function quarantine(
  path: string,
  clock: Pick<Clock, "now">,
  fs: AtomicFs = nodeAtomicFs,
): Promise<string | null> {
  const stem = `${path}.corrupt-${String(clock.now())}`;
  try {
    for (let n = 0; n < MAX_ASIDE; n++) {
      const aside = n === 0 ? stem : `${stem}-${String(n)}`;
      if ((await fs.stat(aside)) !== undefined) continue;
      await fs.rename(path, aside);
      return aside;
    }
    return null;
  } catch (thrown) {
    if (isInvariantError(thrown)) throw thrown;
    return null;
  }
}
