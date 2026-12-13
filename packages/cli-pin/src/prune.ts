// Pruning the cache: a pure plan over a listing that never follows a link, and an executor that removes
// nothing unless every kept pin resolves and skips whatever an installer holds.
import { readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { type LockHandle, tryAcquire } from "@keel-kit/file-lock";
import { type Logger, noopLogger } from "@keel-kit/log";
import { ok, type Result } from "@keel-kit/result";
import {
  type CacheOptions,
  cacheRootOf,
  corruptPrefix,
  lockBaseOf,
  lockPathOf,
  stagePrefix,
} from "./cache.ts";
import type { PinFailure } from "./failures.ts";
import { isExactVersion, type PinRef, readPin } from "./pin.ts";
import { PLATFORMS, type Platform } from "./platform.ts";
import { resolvePinned } from "./resolve.ts";

export const PRUNE_ENTRY_KINDS = ["directory", "file", "symlink", "other"] as const;
export type PruneEntryKind = (typeof PRUNE_ENTRY_KINDS)[number];

/** One name in the cache, as listed without following links. */
export interface PruneEntry {
  /** '/' separated, relative to the cache root: `<tool>/<version>` or `<tool>/<version>/<name>`. */
  readonly path: string;
  readonly kind: PruneEntryKind;
}

/** A pin to keep: one tool at one version. */
export interface PinKey {
  readonly tool: string;
  readonly version: string;
}

const ALTERNATIVES = PLATFORMS.join("|");
const STAGE = new RegExp(`^\\.stage-(${ALTERNATIVES})-[A-Za-z0-9_-]+$`);
const CORRUPT = new RegExp(`^(${ALTERNATIVES})\\.corrupt-\\d+(-\\d+)?$`);

/** The platform a stage or quarantined tree belongs to. */
function platformOfLeftover(name: string): Platform | undefined {
  return PLATFORMS.find(
    (p) => name.startsWith(stagePrefix(p)) || name.startsWith(corruptPrefix(p)),
  );
}

/**
 * Which entries to remove. Pure. Only tools named in `keep` are touched. Of those, a version folder (a
 * plain `x.y.z` directory) that is not kept goes; inside a kept version, the stage folders and quarantined
 * trees left behind go. Links, files, any other name and every tool not in `keep` stay.
 */
export function planPrune(entries: readonly PruneEntry[], keep: readonly PinKey[]): PruneEntry[] {
  const tools = new Set(keep.map((k) => k.tool));
  const kept = new Set(keep.map((k) => `${k.tool}/${k.version}`));
  return entries.filter((e) => {
    if (e.kind !== "directory") return false;
    const parts = e.path.split("/");
    const [tool, version, name] = parts;
    if (tool === undefined || version === undefined || !tools.has(tool)) return false;
    if (parts.length === 2) return isExactVersion(version) && !kept.has(`${tool}/${version}`);
    if (parts.length === 3 && name !== undefined) {
      return kept.has(`${tool}/${version}`) && (STAGE.test(name) || CORRUPT.test(name));
    }
    return false;
  });
}

function kindOf(d: {
  isDirectory(): boolean;
  isFile(): boolean;
  isSymbolicLink(): boolean;
}): PruneEntryKind {
  if (d.isSymbolicLink()) return "symlink";
  if (d.isDirectory()) return "directory";
  return d.isFile() ? "file" : "other";
}

/** The listing planPrune reads: versions of the tools in keep, and the names inside kept versions. */
function listCache(cacheRoot: string, keep: readonly PinKey[]): PruneEntry[] {
  const entries: PruneEntry[] = [];
  const kept = new Set(keep.map((k) => `${k.tool}/${k.version}`));
  const list = (rel: string): { name: string; kind: PruneEntryKind }[] => {
    try {
      return readdirSync(join(cacheRoot, ...rel.split("/")), { withFileTypes: true }).map((d) => ({
        name: d.name,
        kind: kindOf(d),
      }));
    } catch {
      return [];
    }
  };
  const toolDirs = new Map(list("").map((d) => [d.name, d.kind]));
  for (const tool of new Set(keep.map((k) => k.tool))) {
    if (toolDirs.get(tool) !== "directory") continue; // never through a link
    for (const v of list(tool)) {
      const path = `${tool}/${v.name}`;
      entries.push({ path, kind: v.kind });
      if (v.kind === "directory" && kept.has(path)) {
        for (const inner of list(path))
          entries.push({ path: `${path}/${inner.name}`, kind: inner.kind });
      }
    }
  }
  return entries;
}

/** What prunePins did: absolute paths. */
export interface PruneResult {
  readonly removed: string[];
  /** Planned for removal but held by an installer's lock; a later prune removes them. */
  readonly skipped: string[];
}

export interface PruneOptions extends CacheOptions {
  /** Every pin to keep. The cache may be shared by several apps: pass every pin anyone on it keeps. */
  readonly pins: readonly PinRef[];
}

/** Takes the install locks without waiting; undefined when any is held or unusable. */
function lockAll(
  o: CacheOptions,
  paths: readonly string[],
  logger: Logger,
): LockHandle[] | undefined {
  const held: LockHandle[] = [];
  for (const path of paths) {
    const taken = tryAcquire(lockBaseOf(o, path, "cli-pin prune", logger));
    if (!taken.ok) {
      for (const h of held) h.release();
      return undefined;
    }
    held.push(taken.value);
  }
  return held;
}

/**
 * Removes the versions of the kept tools that no pin keeps, and the stages and quarantined trees inside
 * kept versions. Removes nothing, and returns the failure, while any kept pin does not resolve: a failed
 * install must not empty the cache. Skips whatever an installer holds the lock of, never follows a link,
 * and only logs a folder it cannot remove. `removed` lists the absolute paths removed, `skipped` those left
 * for now because an installer held their lock (or the lock could not be used): an empty `removed` with
 * entries in `skipped` means deferred, not nothing to do.
 */
export async function prunePins(o: PruneOptions): Promise<Result<PruneResult, PinFailure>> {
  const logger = o.logger ?? noopLogger;
  const cacheRoot = cacheRootOf(o);
  const keep: PinKey[] = [];
  for (const ref of o.pins) {
    const pin = readPin(ref);
    const resolved = resolvePinned(ref, o);
    if (!resolved.ok) {
      logger.warn("cli_pin.prune_refused", {
        tool: pin.tool,
        version: pin.version,
        kind: resolved.error.kind,
      });
      return resolved;
    }
    keep.push({ tool: pin.tool, version: pin.version });
  }
  const removed: string[] = [];
  const skipped: string[] = [];
  for (const entry of planPrune(listCache(cacheRoot, keep), keep)) {
    const [tool = "", version = "", name] = entry.path.split("/");
    const leftover = name === undefined ? undefined : platformOfLeftover(name);
    const platforms = name === undefined ? PLATFORMS : leftover === undefined ? [] : [leftover];
    const held = lockAll(
      o,
      platforms.map((p) => lockPathOf(o, cacheRoot, tool, version, p)),
      logger,
    );
    const abs = join(cacheRoot, ...entry.path.split("/"));
    if (held === undefined) {
      logger.info("cli_pin.prune_skipped", { path: entry.path, reason: "locked" });
      skipped.push(abs);
      continue;
    }
    try {
      rmSync(abs, { recursive: true, force: true });
      removed.push(abs);
      logger.info("cli_pin.pruned", { path: entry.path });
    } catch (e) {
      logger.warn("cli_pin.prune_failed", { path: entry.path, err: e });
    } finally {
      for (const h of held) h.release();
    }
  }
  return ok({ removed, skipped });
}
