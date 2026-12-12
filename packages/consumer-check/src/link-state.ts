// What keel-unlink runs on: the link state file, the repository root and the restore. keel-link can
// replace the installed @keel-kit/result (and so the zod it would load) with a checkout that does not
// load, and keel-unlink is how that is put back, so this module loads without either: it imports their
// types only, checks the state file's shape by hand, and builds failures as LinkFailures.make builds
// them (see plain-result.ts). link.ts re-exports it with keelLink and the failure set.

import {
  existsSync,
  lstatSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmdirSync,
  rmSync,
  symlinkSync,
  unlinkSync,
} from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import type { FailureIn, Result } from "@keel-kit/result";
import { LINK_STATE_FILE, STASH_DIR } from "./link-paths.ts";
import { err, ok } from "./plain-result.ts";
import { isObject, type ParsedObject, workspaceDirs } from "./repo.ts";

export { LINK_STATE_FILE, STASH_DIR } from "./link-paths.ts";

export interface LinkEntry {
  readonly package: string;
  /** The repository-relative node_modules entry that now points at keel. */
  readonly path: string;
  /** The absolute keel package directory it points at. */
  readonly linkedTo: string;
  /** How to put back what was there: a symlink (pnpm) or a directory moved aside (npm). */
  readonly restore:
    | { readonly kind: "symlink"; readonly target: string }
    | { readonly kind: "moved"; readonly stash: string };
}

export interface LinkState {
  readonly keelDir: string;
  readonly links: readonly LinkEntry[];
}

/** The payload of each way keel-link and keel-unlink can fail; link.ts declares LinkFailures from it. */
// A type alias, not an interface: the result package's PayloadMap needs an index signature.
export type LinkFailurePayloads = {
  not_a_keel_checkout: { path: string };
  not_repository_root: { path: string; root: string };
  unknown_package: { name: string; known: string[] };
  not_installed: { name: string };
  already_linked: { path: string; keelDir: string };
  not_linked: { path: string };
  unreadable: { path: string; reason: string };
  io: { path: string; reason: string };
};
export type LinkFailure = FailureIn<LinkFailurePayloads, keyof LinkFailurePayloads>;

export function reason(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export function lstat(path: string): ReturnType<typeof lstatSync> | undefined {
  try {
    return lstatSync(path);
  } catch {
    return undefined;
  }
}

/** True when value has these keys and no others. */
function hasExactly(value: ParsedObject, keys: readonly string[]): boolean {
  const own = Object.keys(value);
  return own.length === keys.length && keys.every((k) => own.includes(k));
}

const isString = (value: unknown): value is string => typeof value === "string";

function isRestore(value: unknown): value is LinkEntry["restore"] {
  if (!isObject(value)) return false;
  if (value["kind"] === "symlink")
    return hasExactly(value, ["kind", "target"]) && isString(value["target"]);
  if (value["kind"] === "moved")
    return hasExactly(value, ["kind", "stash"]) && isString(value["stash"]);
  return false;
}

function isLinkEntry(value: unknown): value is LinkEntry {
  return (
    isObject(value) &&
    hasExactly(value, ["package", "path", "linkedTo", "restore"]) &&
    isString(value["package"]) &&
    isString(value["path"]) &&
    isString(value["linkedTo"]) &&
    isRestore(value["restore"])
  );
}

/** The shape keel-link writes, every object strict: no key missing, none added. */
export function isLinkState(value: unknown): value is LinkState {
  return (
    isObject(value) &&
    hasExactly(value, ["keelDir", "links"]) &&
    isString(value["keelDir"]) &&
    Array.isArray(value["links"]) &&
    value["links"].every(isLinkEntry)
  );
}

function unreadableState(path: string, why: string): LinkFailure {
  return {
    kind: "unreadable",
    message: `cannot read ${path}: ${why}; restore what it lists by hand, or reinstall, then delete it`,
    path,
    reason: why,
  };
}

/** Reads .keel/link-state.json; undefined when there is none. */
export function readLinkState(root: string): Result<LinkState | undefined, LinkFailure> {
  const path = join(root, LINK_STATE_FILE);
  if (!existsSync(path)) return ok(undefined);
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (isLinkState(parsed)) return ok(parsed);
    return err(unreadableState(path, "not a link state keel-link wrote"));
  } catch (e) {
    return err(unreadableState(path, reason(e)));
  }
}

/**
 * The repository a folder belongs to: the nearest folder at or above it that holds a package.json,
 * or, when that folder is a package of a workspace (pnpm-workspace.yaml or npm workspaces) further
 * up, the root of that workspace. keel-link and keel-unlink act there, wherever they are run from.
 */
export function repositoryRoot(dir: string): string {
  let start = resolve(dir);
  for (let d = start; ; d = dirname(d)) {
    if (existsSync(join(d, "package.json"))) {
      start = d;
      break;
    }
    if (dirname(d) === d) break;
  }
  for (let d = dirname(start); d !== start; d = dirname(d)) {
    const member = relative(d, start).split(sep).join("/");
    const dirs = workspaceDirs(d);
    if (dirs.ok && dirs.value.includes(member)) return d;
    if (dirname(d) === d) break;
  }
  return start;
}

/** Refuses a root that is a workspace package or a folder inside a repository, before anything changes. */
export function atRepositoryRoot(root: string): Result<void, LinkFailure> {
  const found = repositoryRoot(root);
  if (found === resolve(root)) return ok(undefined);
  return err({
    kind: "not_repository_root",
    message: `${root} is inside the repository at ${found}; run it there`,
    path: root,
    root: found,
  });
}

/** The workspace package folders of root, relative to it, the root itself as "". */
export function workspaceFolders(root: string): Result<string[], LinkFailure> {
  const dirs = workspaceDirs(root);
  if (dirs.ok) return dirs;
  const { path, message } = dirs.error;
  return err({ kind: "unreadable", message, path, reason: message });
}

/**
 * The folders, relative to root, that hold a link state: the root and any workspace package. Only
 * the root should; a state in a workspace package is one a link from inside the package left.
 */
export function stateDirs(root: string): Result<string[], LinkFailure> {
  const dirs = workspaceFolders(root);
  if (!dirs.ok) return dirs;
  return ok(dirs.value.filter((dir) => existsSync(join(root, dir, LINK_STATE_FILE))));
}

export interface UnlinkReport {
  /** Entries put back as they were. */
  readonly restored: readonly string[];
  /** Entries a link that stopped half-way never reached: still as they were before it; left as they are. */
  readonly untouched: readonly string[];
  /** Entries that no longer pointed at keel (an install replaced them); left as they are. */
  readonly skipped: readonly string[];
}

function removeEmptyStashDirs(base: string, link: LinkEntry): void {
  if (link.restore.kind !== "moved") return;
  const stash = link.restore.stash;
  const stashRoot = stash.slice(0, stash.indexOf(`/${STASH_DIR}/`) + STASH_DIR.length + 1);
  for (const dir of [dirname(stash), stashRoot]) {
    try {
      rmdirSync(join(base, dir));
    } catch {
      // Not empty, or already gone.
    }
  }
}

type Outcome = "restored" | "untouched" | "skipped";

/** Puts one entry back, relative to the folder whose state listed it. */
function restoreEntry(base: string, link: LinkEntry): Outcome {
  const abs = join(base, link.path);
  const stat = lstat(abs);
  const target = stat?.isSymbolicLink() === true ? readlinkSync(abs) : undefined;
  if (target === link.linkedTo) {
    unlinkSync(abs);
    if (link.restore.kind === "symlink") symlinkSync(link.restore.target, abs, "dir");
    else renameSync(join(base, link.restore.stash), abs);
    return "restored";
  }
  if (link.restore.kind === "symlink") {
    // The original store link, never replaced; or nothing, as a link that stopped between removing
    // it and linking left it: put it back.
    if (target === link.restore.target) return "untouched";
    if (stat === undefined && existsSync(dirname(abs))) {
      symlinkSync(link.restore.target, abs, "dir");
      return "restored";
    }
    return "skipped";
  }
  const stash = join(base, link.restore.stash);
  if (!existsSync(stash)) return stat === undefined ? "skipped" : "untouched";
  if (stat === undefined && existsSync(dirname(abs))) {
    renameSync(stash, abs);
    return "restored";
  }
  // The entry was replaced since: the moved-aside copy is stale and is dropped.
  rmSync(stash, { recursive: true, force: true });
  return "skipped";
}

/**
 * Restores what keelLink replaced and removes .keel/link-state.json: the root's, and any a link
 * made from inside a workspace package left there.
 */
export function keelUnlink(root: string): Result<UnlinkReport, LinkFailure> {
  const atRoot = atRepositoryRoot(root);
  if (!atRoot.ok) return atRoot;
  const dirs = stateDirs(root);
  if (!dirs.ok) return dirs;
  if (dirs.value.length === 0) {
    const path = join(root, LINK_STATE_FILE);
    return err({ kind: "not_linked", message: "nothing is linked here", path });
  }
  const report: Record<Outcome, string[]> = { restored: [], untouched: [], skipped: [] };
  for (const dir of dirs.value) {
    const base = join(root, dir);
    const state = readLinkState(base);
    if (!state.ok) return state;
    for (const link of state.value?.links.toReversed() ?? []) {
      const shown = dir === "" ? link.path : `${dir}/${link.path}`;
      try {
        report[restoreEntry(base, link)].push(shown);
        removeEmptyStashDirs(base, link);
      } catch (e) {
        const why = reason(e);
        return err({
          kind: "io",
          message: `cannot restore ${shown}: ${why}; fix that and run keel-unlink again`,
          path: shown,
          reason: why,
        });
      }
    }
    try {
      rmSync(join(base, LINK_STATE_FILE), { force: true });
      rmdirSync(join(base, ".keel"));
    } catch {
      // .keel holds other files (the adoption file): it stays.
    }
  }
  return ok(report);
}
