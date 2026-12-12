// keel-link points a consumer's installed keel packages at a local keel checkout, so a watched
// `dist` there is what the consumer runs. It swaps the entries under node_modules and touches no
// committed file: no manifest, lockfile or workspace file changes. What it replaced is recorded in
// the gitignored .keel/link-state.json; keel-unlink restores it, and keel-check fails while the
// file exists. The state, the root and the unlink live in link-state.ts, which loads without the
// packages a link can replace.

import {
  mkdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { defineFailures, err, type Failures, ok, type Result } from "@keel-kit/result";
import { z } from "zod";
import {
  atRepositoryRoot,
  isLinkState,
  LINK_STATE_FILE,
  type LinkEntry,
  type LinkFailure,
  type LinkFailurePayloads,
  type LinkState,
  lstat,
  readLinkState,
  reason,
  STASH_DIR,
  stateDirs,
  workspaceFolders,
} from "./link-state.ts";
import { isObject, workspaceDirs } from "./repo.ts";
import { scopedName } from "./scope.ts";

export {
  keelUnlink,
  LINK_STATE_FILE,
  type LinkEntry,
  type LinkFailure,
  type LinkState,
  readLinkState,
  repositoryRoot,
  type UnlinkReport,
} from "./link-state.ts";

/** The shape keel-link writes; link-state.ts owns the check, so keel-unlink reads it without zod. */
export const linkStateSchema: z.ZodType<LinkState> = z.custom<LinkState>(isLinkState, {
  message: "not a link state keel-link wrote",
});

export const LinkFailures: Failures<LinkFailurePayloads> = defineFailures({
  not_a_keel_checkout: z.object({ path: z.string() }),
  not_repository_root: z.object({ path: z.string(), root: z.string() }),
  unknown_package: z.object({ name: z.string(), known: z.array(z.string()) }),
  not_installed: z.object({ name: z.string() }),
  already_linked: z.object({ path: z.string(), keelDir: z.string() }),
  not_linked: z.object({ path: z.string() }),
  unreadable: z.object({ path: z.string(), reason: z.string() }),
  io: z.object({ path: z.string(), reason: z.string() }),
});

const NOT_A_CHECKOUT_HINT =
  "pass the root folder of a keel checkout, where its workspace file lies";

/** package name -> absolute package directory, from the keel checkout's workspace. */
function keelPackages(keelDir: string): Result<Map<string, string>, LinkFailure> {
  const dirs = workspaceDirs(keelDir);
  if (!dirs.ok) {
    return err(
      LinkFailures.make(
        "not_a_keel_checkout",
        `${keelDir} is not a keel checkout: it is no workspace root; ${NOT_A_CHECKOUT_HINT}`,
        { path: keelDir },
      ),
    );
  }
  const packages = new Map<string, string>();
  for (const dir of dirs.value) {
    if (dir === "") continue;
    try {
      const manifest: unknown = JSON.parse(
        readFileSync(join(keelDir, dir, "package.json"), "utf8"),
      );
      if (isObject(manifest) && typeof manifest["name"] === "string") {
        packages.set(manifest["name"], join(keelDir, dir));
      }
    } catch (e) {
      const path = join(keelDir, dir, "package.json");
      const why = reason(e);
      return err(
        LinkFailures.make("unreadable", `cannot read ${path}: ${why}`, { path, reason: why }),
      );
    }
  }
  if (packages.size === 0) {
    return err(
      LinkFailures.make(
        "not_a_keel_checkout",
        `${keelDir} is not a keel checkout: its workspace holds no packages; ${NOT_A_CHECKOUT_HINT}`,
        { path: keelDir },
      ),
    );
  }
  return ok(packages);
}

// Temp file plus rename, as in guards' snapshot gate, until the file-store package owns the atomic write.
function writeState(root: string, state: LinkState): Result<void, LinkFailure> {
  const path = join(root, LINK_STATE_FILE);
  try {
    mkdirSync(dirname(path), { recursive: true });
    const temp = `${path}.${process.pid}.tmp`;
    writeFileSync(temp, `${JSON.stringify(state, null, 2)}\n`);
    renameSync(temp, path);
    return ok();
  } catch (e) {
    const why = reason(e);
    return err(LinkFailures.make("io", `cannot write ${path}: ${why}`, { path, reason: why }));
  }
}

/** What keelLink did: the link as it now stands, and the entries this call added to it. */
export interface LinkReport {
  /** Every entry of the link, earlier ones first; what .keel/link-state.json records. */
  readonly state: LinkState;
  /** The entries this call linked; empty when every named package was linked already. */
  readonly added: readonly LinkEntry[];
}

/** The absolute path with every symbolic link resolved; resolved only, when it does not exist. */
function realPath(path: string): string {
  try {
    return realpathSync(resolve(path));
  } catch {
    return resolve(path);
  }
}

/** One folder, whether named through a symlink or not. */
function samePath(a: string, b: string): boolean {
  if (resolve(a) === resolve(b)) return true;
  try {
    return realpathSync(a) === realpathSync(b);
  } catch {
    return false;
  }
}

/**
 * The link already standing at root, if any. A link can only be added to when its state is the
 * root's own and points at the same checkout; anything else is already_linked.
 */
function standingLink(root: string, keelDir: string): Result<LinkState | undefined, LinkFailure> {
  const existing = stateDirs(root);
  if (!existing.ok) return existing;
  const stray = existing.value.find((dir) => dir !== "");
  if (stray !== undefined) {
    const path = join(root, stray, LINK_STATE_FILE);
    const state = readLinkState(join(root, stray));
    if (!state.ok) return state;
    return err(
      LinkFailures.make(
        "already_linked",
        `a link made inside a workspace package stands (${path}); run keel-unlink, then keel-link with all the packages`,
        { path, keelDir: state.value?.keelDir ?? "" },
      ),
    );
  }
  const state = readLinkState(root);
  if (!state.ok || state.value === undefined) return state;
  if (!samePath(state.value.keelDir, keelDir)) {
    const path = join(root, LINK_STATE_FILE);
    return err(
      LinkFailures.make(
        "already_linked",
        `already linked to the keel checkout at ${state.value.keelDir} (${path}); add packages from that checkout, or run keel-unlink, then keel-link with all the packages from ${keelDir}`,
        { path, keelDir: state.value.keelDir },
      ),
    );
  }
  return ok(state.value);
}

/**
 * Points every installed copy of each package (in the root and in each workspace package) at its
 * directory in keelDir. Names may be short ("result") or full. Nothing is changed unless every
 * package is found in keel and installed at least once.
 *
 * On a standing link to the same checkout it adds the entries that link does not list yet; an
 * entry it lists already is left as it is, so naming a linked package again changes nothing.
 */
export function keelLink(
  root: string,
  keelDir: string,
  packages: readonly string[],
): Result<LinkReport, LinkFailure> {
  const atRoot = atRepositoryRoot(root);
  if (!atRoot.ok) return atRoot;
  // The checkout by its real path, so the entries and the state name it alike, however it was named.
  const realKeelDir = realPath(keelDir);
  const keel = keelPackages(realKeelDir);
  if (!keel.ok) return keel;
  const standing = standingLink(root, realKeelDir);
  if (!standing.ok) return standing;
  const earlier = standing.value?.links ?? [];
  const listed = new Set(earlier.map((link) => link.path));
  const dirs = workspaceFolders(root);
  if (!dirs.ok) return dirs;

  const links: LinkEntry[] = [];
  // "result" and "@keel-kit/result" name one package; each is linked once.
  for (const name of new Set(packages.map((p) => scopedName(p)))) {
    const linkedTo = keel.value.get(name);
    if (linkedTo === undefined) {
      return err(
        LinkFailures.make("unknown_package", `${name} is not a package of the keel checkout`, {
          name,
          known: [...keel.value.keys()].toSorted(),
        }),
      );
    }
    let found = false;
    for (const dir of dirs.value) {
      const modules = dir === "" ? "node_modules" : `${dir}/node_modules`;
      const path = `${modules}/${name}`;
      if (listed.has(path)) {
        found = true;
        continue;
      }
      const stat = lstat(join(root, path));
      if (stat === undefined) continue;
      found = true;
      if (stat.isSymbolicLink()) {
        links.push({
          package: name,
          path,
          linkedTo,
          restore: { kind: "symlink", target: readlinkSync(join(root, path)) },
        });
      } else if (stat.isDirectory()) {
        links.push({
          package: name,
          path,
          linkedTo,
          restore: { kind: "moved", stash: `${modules}/${STASH_DIR}/${name}` },
        });
      }
    }
    if (!found) {
      return err(LinkFailures.make("not_installed", `${name} is not installed here`, { name }));
    }
  }

  const keelDirInState = standing.value?.keelDir ?? realKeelDir;
  const state: LinkState = { keelDir: keelDirInState, links: [...earlier, ...links] };
  if (links.length === 0) return ok({ state, added: [] });
  // The state is written first, so a link interrupted half-way can still be undone.
  const written = writeState(root, state);
  if (!written.ok) return written;
  for (const [index, link] of links.entries()) {
    const abs = join(root, link.path);
    let touched = false;
    try {
      if (link.restore.kind === "symlink") {
        unlinkSync(abs);
      } else {
        const stash = join(root, link.restore.stash);
        mkdirSync(dirname(stash), { recursive: true });
        renameSync(abs, stash);
      }
      touched = true;
      symlinkSync(link.linkedTo, abs, "dir");
    } catch (e) {
      // The state now lists only what is on disk: the earlier entries, the ones linked so far, and
      // this one if it was moved aside. If that write fails too, the fuller state still restores
      // everything, since keel-unlink leaves an entry that was never reached as it is.
      // A first link that changed nothing leaves no state at all.
      const kept = [...earlier, ...links.slice(0, touched ? index + 1 : index)];
      if (kept.length === 0) removeState(root);
      else writeState(root, { keelDir: keelDirInState, links: kept });
      const why = reason(e);
      return err(
        LinkFailures.make(
          "io",
          `cannot link ${link.path}: ${why}; ${nextStep(earlier.length > 0, touched, kept.length)}`,
          {
            path: link.path,
            reason: why,
          },
        ),
      );
    }
  }
  return ok({ state, added: links });
}

/**
 * What to do after a link stopped half-way. Running the same keel-link again finishes it when the
 * failing entry was never touched: the entries linked so far are listed and left as they are. An
 * entry moved aside or removed but not linked is put back by keel-unlink only.
 */
function nextStep(added: boolean, touched: boolean, kept: number): string {
  if (kept === 0) return "nothing was changed; fix that and run keel-link again";
  if (touched) {
    return added
      ? "the earlier link stands; run keel-unlink to undo all of it"
      : "run keel-unlink to undo the partial link";
  }
  return added
    ? "the earlier link stands; fix that and run keel-link again to add the rest, or run keel-unlink to undo all of it"
    : "fix that and run keel-link again to finish the link, or run keel-unlink to undo the partial link";
}

function removeState(root: string): void {
  try {
    rmSync(join(root, LINK_STATE_FILE), { force: true });
    rmdirSync(join(root, ".keel"));
  } catch {
    // .keel holds other files (the adoption file): it stays.
  }
}
