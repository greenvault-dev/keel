// test-gate/vitest (node): what a Vitest config and its tests use. The only file that imports vitest, an
// optional peer.
import { lstatSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { availableParallelism, homedir, loadavg, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Clock } from "@keel-kit/base";
import { ensurePrivateDir, ignoredPathVariables, keelPaths, ownDir } from "@keel-kit/base/paths";
import { type Logger, noopLogger } from "@keel-kit/log";
import { afterAll, onTestFinished, type RunnerTestFile, TestRunner } from "vitest";
import { GATE_ENV } from "./env.ts";
import { chooseTmpDir, TMP_DIR_MAX_BYTES } from "./tmp.ts";
import { pickWorkers } from "./workers.ts";

type Env = Readonly<Record<string, string | undefined>>;

export interface ResolveWorkersOptions {
  /** Default: process.env. GATE_ENV picks gated sizing; VITEST_MAX_WORKERS leaves the choice to Vitest. */
  readonly env?: Env;
  /** Default: process.argv. A --maxWorkers flag leaves the choice to Vitest. */
  readonly argv?: readonly string[];
  /** Default: os.availableParallelism(). */
  readonly cpus?: number;
  /** Default: the one-minute os.loadavg(). */
  readonly load1?: number;
  /** One info line, `test_gate_workers`, with the count and what it came from. */
  readonly logger?: Logger;
}

const MAX_WORKERS_FLAG = /^--(maxWorkers|max-workers)(=|$)/;

/**
 * The `maxWorkers` for a Vitest config: pickWorkers over the idle cores, gated when GATE_ENV is "1".
 * undefined when the --maxWorkers flag or VITEST_MAX_WORKERS sets it, which then wins.
 */
export function resolveWorkers(o?: ResolveWorkersOptions): number | undefined {
  const env = o?.env ?? process.env;
  const argv = o?.argv ?? process.argv;
  const logger = o?.logger ?? noopLogger;
  const by = argv.some((a) => MAX_WORKERS_FLAG.test(a))
    ? "flag"
    : env.VITEST_MAX_WORKERS !== undefined && env.VITEST_MAX_WORKERS !== ""
      ? "env"
      : undefined;
  if (by !== undefined) {
    logger.info("test_gate_workers", { by });
    return undefined;
  }
  const cpus = o?.cpus ?? availableParallelism();
  const load1 = o?.load1 ?? loadavg()[0] ?? 0;
  const gated = env[GATE_ENV] === "1";
  const workers = pickWorkers({ cpus, load1, gated });
  logger.info("test_gate_workers", { by: "load", workers, cpus, load1, gated });
  return workers;
}

/** Vitest's own per-test and per-hook timeout, kept locally so a slow test still shows. */
export const LOCAL_TIMEOUT_MS = 5000;
/**
 * The per-test and per-hook timeout on CI. An estimate: a test that took about 130 ms locally stalled past
 * 5 s on a loaded shared CI runner.
 */
export const CI_TIMEOUT_MS = 15_000;

/** True when CI is set to anything but "", "0" or "false". */
function onCi(env: Env): boolean {
  const ci = env.CI;
  return ci !== undefined && ci !== "" && ci !== "0" && ci.toLowerCase() !== "false";
}

/** CI_TIMEOUT_MS for tests and hooks on CI; nothing locally, so Vitest's own default applies. */
export function ciTimeouts(env?: Env): { testTimeout?: number; hookTimeout?: number } {
  return onCi(env ?? process.env) ? { testTimeout: CI_TIMEOUT_MS, hookTimeout: CI_TIMEOUT_MS } : {};
}

/**
 * How long nothing in an entry of the swept folder must have changed before the entry is removed. An
 * estimate: Vitest 5 removes its own temp folders when a run closes, so what is left comes from killed
 * runs; six hours stays clear of a long run, or a watch session, that is still writing below its folder.
 */
export const TMP_MAX_AGE_MS: number = 6 * 60 * 60 * 1000;

/** `<cache>/test-gate/tmp`, or `<system temp>/ktg-<uid>` when only that is short enough for a socket. */
function defaultTmpDir(): string {
  const own = join(ownDir(keelPaths(process.env, { home: homedir() }).cache, "test-gate"), "tmp");
  return chooseTmpDir(own, tmpdir(), process.getuid?.());
}

/** True when path, or anything below it, changed after cutoff. Symbolic links are not followed. */
function changedSince(path: string, cutoff: number): boolean {
  const stat = lstatSync(path);
  if (stat.mtimeMs > cutoff) return true;
  if (!stat.isDirectory()) return false;
  return readdirSync(path).some((name) => changedSince(join(path, name), cutoff));
}

/** Removes the direct children of dir in which nothing changed since now - maxAgeMs. Returns their names. */
function sweep(dir: string, now: number, maxAgeMs: number): string[] {
  const removed: string[] = [];
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return removed;
  }
  for (const name of names) {
    const path = join(dir, name);
    try {
      if (changedSince(path, now - maxAgeMs)) continue;
      rmSync(path, { recursive: true, force: true });
      removed.push(name);
    } catch {
      // Another run removed it or is using it.
    }
  }
  return removed;
}

export { TMP_DIR_MAX_BYTES } from "./tmp.ts";

export interface SweptTmpOptions {
  /** The folder; a relative one is taken from the working directory. Default `<cache>/test-gate/tmp`, or
   * `<system temp>/ktg-<uid>` when that is too long. */
  readonly dir?: string;
  /** Default TMP_MAX_AGE_MS. */
  readonly maxAgeMs?: number;
  /** What "now" is when entries are judged by age. Default: the system clock. */
  readonly clock?: Pick<Clock, "now">;
  readonly logger?: Logger;
}

/**
 * Points TMPDIR, TMP and TEMP at one private (0700) folder outside the repository and `node_modules`, and
 * removes its entries in which nothing changed for maxAgeMs. Call it at the top of a Vitest config, before
 * Vitest builds its projects. Idempotent: a second call, also in a process that inherited the first one's
 * TMPDIR, keeps the same folder. A KEEL_CACHE_HOME or XDG_CACHE_HOME that is not an absolute path is ignored, with
 * a warning (`test_gate_path_ignored`). Returns the folder; when it cannot be made, or it exists as a symbolic link
 * or another user's folder, warns and returns the unchanged temp folder.
 */
export function useSweptTmp(o?: SweptTmpOptions): string {
  const logger = o?.logger ?? noopLogger;
  if (o?.dir === undefined)
    // keelPaths skips a relative cache root; say so, or the folder moves without a word.
    for (const { name } of ignoredPathVariables(process.env, ["cache"]))
      logger.warn("test_gate_path_ignored", { name });
  const dir = resolve(o?.dir ?? defaultTmpDir());
  const made = ensurePrivateDir(dir);
  if (!made.ok) {
    const e = made.error;
    // A link or another user's folder is named by its reason: symlink or foreign_owner.
    logger.warn("test_gate_tmp_unusable", {
      dir,
      kind: e.kind === "not_owned" ? e.reason : e.kind,
    });
    return tmpdir();
  }
  if (o?.dir === undefined && new TextEncoder().encode(dir).length > TMP_DIR_MAX_BYTES)
    // Neither default fits: sockets below it may fail. A `dir` the caller chose is taken as meant.
    logger.warn("test_gate_tmp_long", { dir, maxBytes: TMP_DIR_MAX_BYTES });
  const removed = sweep(dir, o?.clock?.now() ?? Date.now(), o?.maxAgeMs ?? TMP_MAX_AGE_MS);
  if (removed.length > 0) logger.info("test_gate_tmp_swept", { dir, removed: removed.length });
  process.env.TMPDIR = dir;
  process.env.TMP = dir;
  process.env.TEMP = dir;
  return dir;
}

/** Folders made by tempDir and not removed yet. */
const live = new Set<string>();

function remove(dir: string): void {
  live.delete(dir);
  // A server closing in an afterAll can still be writing for a few ms.
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
}

/**
 * A safety net while a test file loads in a Vitest worker: a file-level afterAll that removes whatever is
 * still live. Registered on import, before the file's own hooks, so it runs after them. Under
 * `isolate: false` the module loads once and only the first file gets it; removeAfterFile covers the rest.
 */
if (process.env.VITEST_WORKER_ID !== undefined) {
  try {
    afterAll(() => {
      for (const dir of live) remove(dir);
    });
  } catch {
    // Not while a test file loads (a lazy import inside a test): removeAfterFile still applies.
  }
}

/**
 * Removes dir after the last afterAll of the test file that is running or loading. While the file runs (a
 * beforeAll, a concurrent test) the removal goes first into the file's afterAll list, which Vitest runs
 * last to first; while it loads (top level) it is registered as the file's afterAll. Works under
 * `isolate: false` too, where this module loads only once. Outside Vitest nothing is registered.
 */
function removeAfterFile(dir: string, file: RunnerTestFile | undefined): void {
  try {
    const hooks = file === undefined ? undefined : TestRunner.getSuiteHooks(file);
    if (hooks !== undefined) hooks.afterAll.unshift(() => remove(dir));
    else afterAll(() => remove(dir));
  } catch {
    // Not inside Vitest.
  }
}

/** The test file Vitest is running or loading, if any. */
function currentFile(): RunnerTestFile | undefined {
  try {
    return TestRunner.getCurrentSuite()?.file;
  } catch {
    return undefined;
  }
}

/** What tempDir needs of a test's context: Vitest's `onTestFinished`, bound to that test. */
export interface TestFinished {
  readonly onTestFinished: (fn: () => void) => void;
}

/**
 * A fresh folder `<temp>/<prefix>XXXXXX`. Made in a test, it is removed after that test (after its
 * afterEach hooks); made at a file's top level or in a beforeAll, after the file's last afterAll. In a
 * concurrent test pass the test's context (`tempDir(prefix, ctx)`): without it the folder stays until the
 * file ends, because Vitest cannot tell which of the running concurrent tests is calling.
 */
export function tempDir(prefix: string, ctx?: TestFinished): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  live.add(dir);
  if (ctx !== undefined) {
    ctx.onTestFinished(() => remove(dir));
    return dir;
  }
  const test = TestRunner.getCurrentTest();
  if (test === undefined) removeAfterFile(dir, currentFile());
  else if (test.concurrent === true) removeAfterFile(dir, test.file);
  else onTestFinished(() => remove(dir));
  return dir;
}

/** resolveWorkers and ciTimeouts in one object, without the keys that are unset. */
export function gateDefaults(o?: ResolveWorkersOptions): {
  maxWorkers?: number;
  testTimeout?: number;
  hookTimeout?: number;
} {
  const maxWorkers = resolveWorkers(o);
  return {
    ...(maxWorkers === undefined ? {} : { maxWorkers }),
    ...ciTimeouts(o?.env),
  };
}
