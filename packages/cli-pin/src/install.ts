// Installing a pin: under the install lock, download, check the tarball's integrity before a byte is
// extracted, extract into a stage folder while hashing every file, then rename the folder into place.
import {
  chmodSync,
  createReadStream,
  lstatSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmdirSync,
  rmSync,
} from "node:fs";
import { open } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import { errorCode, randomToken, systemClock, systemRandom } from "@keel-kit/base";
import { acquire, describeHolder, type LockHandle, tryAcquire } from "@keel-kit/file-lock";
import { quarantine } from "@keel-kit/file-store";
import { type Logger, noopLogger } from "@keel-kit/log";
import { err, ok, type Result } from "@keel-kit/result";
import {
  type CacheOptions,
  DEFAULT_STALL_MS,
  type Layout,
  layoutOf,
  lockBaseOf,
  lockPathOf,
  stagePrefix,
} from "./cache.ts";
import { ABSENT, type PinFailure, PinFailures, PRESENT } from "./failures.ts";
import { integrityDisagrees, sha256, sha512, sri } from "./hash.ts";
import { readPackage } from "./package-tar.ts";
import { type Pin, type PinRef, readPin } from "./pin.ts";
import {
  DEFAULT_MAX_TARBALL_BYTES,
  fetchVersion,
  openTarball,
  readFailure,
  startTransfer,
} from "./registry.ts";
import {
  type Installed,
  isLinkedFolder,
  mismatch,
  resolveLayout,
  resolvePinned,
} from "./resolve.ts";

export interface InstallOptions extends CacheOptions {
  /** Replace an install that does not match the pin. The old tree is quarantined beside it, never deleted. */
  readonly force?: boolean;
}

const failed = (message: string, cause?: unknown): PinFailure =>
  PinFailures.make("install_failed", message, {}, cause);

/** Runs a file-system step; a throw becomes `install_failed` naming the step. */
function step<T>(what: string, run: () => T): Result<T, PinFailure> {
  try {
    return ok(run());
  } catch (e) {
    return err(failed(`${what} failed (${errorCode(e) ?? "unknown"})`, e));
  }
}

/** Takes the install lock of the layout: waits unless told not to; `contended` when it gives up. */
async function takeLock(
  pin: Pin,
  layout: Layout,
  o: CacheOptions,
  logger: Logger,
): Promise<Result<LockHandle, PinFailure>> {
  const base = lockBaseOf(
    o,
    lockPathOf(o, layout.cacheRoot, pin.tool, pin.version, layout.platform),
    `${pin.tool} ${pin.version} ${layout.platform}`,
    logger,
  );
  const signals = [o.lock?.signal, o.signal].filter((s) => s !== undefined);
  const signal = signals.length > 1 ? AbortSignal.any(signals) : signals[0];
  const taken =
    o.lock?.wait === false
      ? tryAcquire(base)
      : await acquire({
          ...base,
          ...(o.lock?.pollMs === undefined ? {} : { pollMs: o.lock.pollMs }),
          ...(signal === undefined ? {} : { signal }),
          onWait: (holder) =>
            logger.info("cli_pin.install_waiting", {
              holder: holder === undefined ? "unknown" : describeHolder(holder),
            }),
        });
  if (taken.ok) return taken;
  if (taken.error.kind === "unusable") {
    return err(
      failed(
        `the install lock ${taken.error.path} cannot be used (${taken.error.errno})`,
        taken.error,
      ),
    );
  }
  const holder = taken.error.kind === "contended" ? taken.error.holder : undefined;
  const by = holder === undefined ? "" : ` (${describeHolder(holder)})`;
  return err(
    PinFailures.make(
      "contended",
      `another installer holds the install lock ${base.path}${by}`,
      {},
      taken.error,
    ),
  );
}

/** A file's bytes as a web stream, read in the file stream's chunks. */
function fileStream(path: string): ReadableStream<Uint8Array> {
  const chunks = createReadStream(path)[Symbol.asyncIterator]();
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const next = await chunks.next();
      if (next.done === true) controller.close();
      else if (next.value instanceof Uint8Array) controller.enqueue(next.value);
      else controller.error(new TypeError("a file stream gave a chunk that is not bytes"));
    },
    async cancel() {
      await chunks.return?.();
    },
  });
}

/** Streams a response body to a new file, returning its sha512 SRI and its size in bytes. */
async function download(
  body: ReadableStream<Uint8Array>,
  path: string,
): Promise<{ readonly integrity: string; readonly size: number }> {
  const hash = sha512();
  let size = 0;
  const file = await open(path, "wx", 0o600);
  try {
    for await (const chunk of body) {
      hash.update(chunk);
      size += chunk.byteLength;
      await file.write(chunk);
    }
  } finally {
    await file.close();
  }
  return { integrity: sri(hash), size };
}

/** Writes one body to a new file with its mode, returning its sha256. */
async function writeFile(
  body: ReadableStream<Uint8Array>,
  path: string,
  mode: number,
): Promise<string> {
  const hash = sha256();
  const file = await open(path, "wx", mode);
  try {
    for await (const chunk of body) {
      hash.update(chunk);
      await file.write(chunk);
    }
    await file.chmod(mode); // the umask may have cleared bits open() was given
  } finally {
    await file.close();
  }
  return hash.digest("hex");
}

/** Sets every folder under `dir`, and dir itself, to 0o755: mkdir's mode is cut by the umask. */
function openFolders(dir: string): void {
  chmodSync(dir, 0o755);
  for (const d of readdirSync(dir, { withFileTypes: true })) {
    if (d.isDirectory()) openFolders(join(dir, d.name));
  }
}

/** Sets `top` and each folder below it down to `dir` to 0o755: the folders a recursive mkdir created. */
function openCreated(top: string, dir: string): void {
  let at = top;
  chmodSync(at, 0o755);
  for (const name of relative(top, dir)
    .split(sep)
    .filter((n) => n !== "")) {
    at = join(at, name);
    chmodSync(at, 0o755);
  }
}

/**
 * A registry that serves other bytes than the pin's: logged at warn, since it may be tampering, and told
 * apart from a changed install, which `force` replaces. Forcing does not help here: the registry or the pin
 * is wrong.
 */
function servedMismatch(logger: Logger, file: string, expected: string, found: string): PinFailure {
  logger.warn("cli_pin.registry_mismatch", { file, expected, found });
  return PinFailures.make(
    "mismatch",
    `${file}: expected ${expected}, found ${found}; the registry serves other bytes than the pin records (force does not help: check the registry or the pin)`,
    { file, expected, found },
  );
}

/**
 * Builds the verified tree in `stage`: the version document, the tarball streamed to disk and its
 * integrity compared with the pin before anything is extracted, then every file extracted and hashed.
 */
async function stageTree(
  pin: Pin,
  layout: Layout,
  stage: string,
  o: CacheOptions,
  logger: Logger,
): Promise<Result<string, PinFailure>> {
  const { record } = layout;
  const fetch = o.fetch ?? globalThis.fetch;
  const transfer = startTransfer({
    signal: o.signal,
    stallMs: o.stallMs ?? DEFAULT_STALL_MS,
    clock: o.clock ?? systemClock(),
  });
  const tgz = join(stage, "package.tgz");
  let downloaded: { readonly integrity: string; readonly size: number };
  try {
    const dist = await fetchVersion(fetch, pin.registry, record.spec, transfer);
    if (!dist.ok) return dist;
    if (integrityDisagrees(dist.value.integrity, record.tarballIntegrity)) {
      return err(
        servedMismatch(
          logger,
          `${record.spec} dist.integrity`,
          record.tarballIntegrity,
          dist.value.integrity ?? ABSENT,
        ),
      );
    }
    const maxBytes = record.tarballSize ?? DEFAULT_MAX_TARBALL_BYTES;
    const body = await openTarball(fetch, dist.value.tarball, transfer, maxBytes);
    if (!body.ok) return body;
    try {
      downloaded = await download(body.value, tgz);
    } catch (e) {
      return err(
        failed(
          `the tarball of ${record.spec} could not be downloaded: ${readFailure(transfer, e)}`,
          e,
        ),
      );
    }
  } finally {
    transfer.end();
  }
  const { integrity, size } = downloaded;
  if (record.tarballSize !== undefined && size < record.tarballSize) {
    // A body that ended cleanly before the pinned size is most likely a cut transfer, worth a retry, and
    // is told apart from a registry serving other bytes, which a retry does not mend.
    return err(
      failed(
        `the tarball of ${record.spec} ended after ${String(size)} of the pinned ${String(record.tarballSize)} bytes: the transfer was cut short (try again), unless the registry serves a shorter tarball than the pin records`,
      ),
    );
  }
  if (integrity !== record.tarballIntegrity) {
    return err(
      servedMismatch(logger, `${record.spec} tarball`, record.tarballIntegrity, integrity),
    );
  }
  logger.debug("cli_pin.tarball_verified", { spec: record.spec });

  const tree = join(stage, "tree");
  const made = step(`creating the stage ${tree}`, () => mkdirSync(tree, { mode: 0o755 }));
  if (!made.ok) return made;
  const written = new Set<string>();
  const read = await readPackage(fileStream(tgz), async (file) => {
    const want = Object.hasOwn(record.files, file.path) ? record.files[file.path] : undefined;
    if (want === undefined) return mismatch(file.path, ABSENT, PRESENT);
    const target = join(tree, ...file.path.split("/"));
    let found: string;
    try {
      mkdirSync(dirname(target), { recursive: true, mode: 0o755 });
      found = await writeFile(file.body, target, file.mode);
    } catch (e) {
      return failed(`${file.path} could not be extracted (${errorCode(e) ?? "unknown"})`, e);
    }
    if (found !== want) return mismatch(file.path, want, found);
    written.add(file.path);
    return undefined;
  });
  if (!read.ok) return read;
  const absent = Object.keys(record.files)
    .toSorted()
    .find((f) => !written.has(f));
  if (absent !== undefined) return err(mismatch(absent, record.files[absent] ?? PRESENT, ABSENT));
  const entryMode = step(
    `reading the entry ${join(tree, record.entry)}`,
    () => lstatSync(join(tree, record.entry)).mode,
  );
  if (!entryMode.ok) return entryMode;
  if ((entryMode.value & 0o111) === 0) {
    return err(mismatch(record.entry, "executable", "not executable"));
  }
  const removed = step(`removing the tarball ${tgz}`, () => rmSync(tgz));
  if (!removed.ok) return removed;
  // Folders readable by every user, as the files are: an image build installs as one user for another.
  const opened = step(`opening the folders of ${tree}`, () => openFolders(tree));
  return opened.ok ? ok(tree) : opened;
}

/**
 * Moves the verified tree into place. A tree in the way is quarantined when `replace` (the forced
 * replacement of a mismatch); otherwise it came from an installer outside this lock and is kept when it
 * matches.
 */
async function swap(
  pin: Pin,
  layout: Layout,
  tree: string,
  replace: boolean,
  o: CacheOptions,
  logger: Logger,
): Promise<Result<Installed, PinFailure>> {
  const inWay = step(`reading the install ${layout.dir}`, () =>
    lstatSync(layout.dir, { throwIfNoEntry: false }),
  );
  if (!inWay.ok) return inWay;
  if (inWay.value !== undefined && !replace) {
    // Nothing was there under the lock; an installer that does not share the lock folder put it there.
    // Keep it when it matches; a mismatch is never overwritten without force.
    return resolveLayout(layout, pin.version);
  }
  if (inWay.value !== undefined) {
    const aside = await quarantine(layout.dir, o.clock ?? systemClock());
    if (aside === null) return err(failed(`the install at ${layout.dir} could not be moved aside`));
    logger.warn("cli_pin.quarantined", { dir: layout.dir, aside });
  }
  try {
    renameSync(tree, layout.dir);
  } catch (e) {
    // Another installer that does not share this lock folder renamed its own verified tree first.
    const now = resolveLayout(layout, pin.version);
    if (now.ok) return now;
    return err(failed(`the install could not be moved into ${layout.dir}`, e));
  }
  logger.info("cli_pin.installed", { dir: layout.dir });
  return ok({ bin: join(layout.dir, layout.record.entry), dir: layout.dir, version: pin.version });
}

/** Removes dir and its parents up to and including `top`, each only while empty. */
function removeEmptyUpTo(dir: string, top: string): void {
  for (let at = dir; at.length >= top.length; at = dirname(at)) {
    try {
      rmdirSync(at);
    } catch {
      return; // not empty (another platform, a quarantined tree) or already gone
    }
    if (at === top) return;
  }
}

async function installHeld(
  pin: Pin,
  layout: Layout,
  o: InstallOptions,
  logger: Logger,
): Promise<Result<Installed, PinFailure>> {
  const before = resolveLayout(layout, pin.version);
  if (before.ok) return before; // installed already, by us earlier or by the installer we waited for
  const replaceable =
    before.error.kind === "mismatch" && o.force === true && !isLinkedFolder(before.error);
  if (before.error.kind !== "missing" && !replaceable) return before;
  if (before.error.kind === "mismatch") {
    logger.warn("cli_pin.replacing_mismatch", { file: before.error.file });
  }
  // The first folder mkdir created, so a failed install can take its empty folders away again.
  const made = step(`creating the version folder ${layout.versionDir}`, () =>
    mkdirSync(layout.versionDir, { recursive: true, mode: 0o755 }),
  );
  if (!made.ok) return made;
  const top = made.value;
  if (top !== undefined) {
    const opened = step(`opening the version folder ${layout.versionDir}`, () =>
      openCreated(top, layout.versionDir),
    );
    if (!opened.ok) {
      removeEmptyUpTo(layout.versionDir, top);
      return opened;
    }
  }
  let installed = false;
  const stage = join(
    layout.versionDir,
    `${stagePrefix(layout.platform)}${randomToken(systemRandom, 8)}`,
  );
  const staged = step(`creating the stage ${stage}`, () =>
    mkdirSync(stage, { recursive: true, mode: 0o700 }),
  );
  if (!staged.ok) return staged;
  try {
    const tree = await stageTree(pin, layout, stage, o, logger);
    if (!tree.ok) return tree;
    const swapped = await swap(
      pin,
      layout,
      tree.value,
      before.error.kind === "mismatch",
      o,
      logger,
    );
    installed = swapped.ok;
    return swapped;
  } finally {
    try {
      rmSync(stage, { recursive: true, force: true });
    } catch (e) {
      logger.warn("cli_pin.stage_not_removed", { stage, err: e });
    }
    if (!installed && made.value !== undefined) removeEmptyUpTo(layout.versionDir, made.value);
  }
}

/**
 * Installs the pin for the platform under its install lock. A complete, matching install (also one a
 * concurrent installer just finished) is returned as it is. A mismatched install is left untouched and
 * reported unless `force`, which quarantines it beside the new one. The tarball's integrity is checked
 * before extraction, every file is hashed as it is written, and the tree appears by one folder rename,
 * so a failure leaves the cache exactly as it was. Never falls back to another version.
 */
export async function installPinned(
  ref: PinRef,
  o: InstallOptions = {},
): Promise<Result<Installed, PinFailure>> {
  const pin = readPin(ref);
  const layout = layoutOf(pin, o);
  if (!layout.ok) return layout;
  const logger = (o.logger ?? noopLogger).child({
    tool: pin.tool,
    version: pin.version,
    platform: layout.value.platform,
  });
  const lock = await takeLock(pin, layout.value, o, logger);
  if (!lock.ok) return lock;
  try {
    return await installHeld(pin, layout.value, o, logger);
  } finally {
    lock.value.release();
  }
}

/**
 * The installed CLI, installed first when nothing is there. A mismatch is reported and never overwritten;
 * replacing one is installPinned with `force`.
 */
export async function ensurePinned(
  ref: PinRef,
  o: CacheOptions = {},
): Promise<Result<Installed, PinFailure>> {
  const now = resolvePinned(ref, o);
  if (now.ok || now.error.kind !== "missing") return now;
  return installPinned(ref, o);
}
