// checkToolkit: every check over one workspace, its packed tarballs and the registry.
import { ok, type Result } from "@keel-kit/result";
import { checkChangesetPresent } from "./checks/changesets.ts";
import {
  checkFakeOwner,
  checkLayering,
  checkMapOnly,
  checkPlatform,
  checkSourceCondition,
  checkTestingSubpath,
} from "./checks/code.ts";
import {
  checkCatalogOnly,
  checkFilesField,
  checkPeerFoundation,
  checkPublishExports,
  checkReadmeSections,
} from "./checks/manifests.ts";
import { checkApiDiff, checkTarballs, readPackedDir, type TarballFiles } from "./checks/packed.ts";
import {
  checkCycles,
  checkFixedGroups,
  checkManifest,
  checkMapDeps,
  checkPublisher,
  checkUniqueNames,
  checkWaves,
} from "./checks/structure.ts";
import { checkActionPins, checkEnginesFloor } from "./checks/workflows.ts";
import { createContext } from "./context.ts";
import type { ToolkitCheckFailure } from "./failures.ts";
import type { RegistryRead } from "./registry.ts";
import { TOOLKIT_CHECKS, type ToolkitCheckId, type ToolkitReport } from "./vocabulary.ts";
import { loadWorkspace } from "./workspace.ts";

export interface ToolkitCheckOptions {
  /** The git ref changes are measured from (changeset-present). */
  readonly base: string;
  /** A directory holding one `pnpm pack` tarball per published package (packed-exports, files, api-diff). */
  readonly packedDir: string;
  /** The registry read for api-diff. */
  readonly registry: RegistryRead;
  /** The checks to run; default every check. */
  readonly checks?: readonly ToolkitCheckId[];
}

/**
 * Runs the checks over the workspace at `root`. Fails only when the workspace cannot be judged at all (no
 * workspace file, or the package map or publisher file is missing or invalid); every broken rule is a finding.
 * A check that examined nothing is a finding too.
 */
export function checkToolkit(
  root: string,
  o: ToolkitCheckOptions,
): Promise<Result<ToolkitReport, ToolkitCheckFailure>> {
  return runChecks(root, o);
}

/** The checks that read the packed tarballs: their tarball half needs a packed directory. */
export const TARBALL_CHECKS: readonly ToolkitCheckId[] = ["packed-exports", "files", "api-diff"];

/**
 * checkToolkit, for the bin: without `packedDir` (the pack failed) the tarball half of packed-exports and files
 * is left out and api-diff, which has no other half, is not run; the caller says why they were not judged.
 */
export async function runChecks(
  root: string,
  o: Omit<ToolkitCheckOptions, "packedDir"> & { readonly packedDir: string | undefined },
): Promise<Result<ToolkitReport, ToolkitCheckFailure>> {
  const loaded = loadWorkspace(root);
  if (!loaded.ok) return loaded;
  const ctx = createContext(loaded.value);
  const selected = o.checks ?? TOOLKIT_CHECKS;
  const checks = o.packedDir === undefined ? selected.filter((c) => c !== "api-diff") : selected;
  const on = (id: ToolkitCheckId): boolean => checks.includes(id);

  if (on("manifest")) checkManifest(ctx);
  if (on("unique-names")) checkUniqueNames(ctx);
  if (on("publisher")) checkPublisher(ctx);
  if (on("map-deps")) {
    checkMapDeps(ctx);
    checkMapOnly(ctx);
  }
  if (on("cycles")) checkCycles(ctx);
  if (on("waves")) checkWaves(ctx);
  if (on("fixed-groups")) checkFixedGroups(ctx);
  if (on("layering")) checkLayering(ctx);
  if (on("platform")) checkPlatform(ctx);
  if (on("testing-subpath")) checkTestingSubpath(ctx);
  if (on("fake-owner")) checkFakeOwner(ctx);
  if (on("source-condition")) checkSourceCondition(ctx);
  if (on("catalog-only")) checkCatalogOnly(ctx);
  if (on("peer-foundation")) checkPeerFoundation(ctx);
  if (on("readme-sections")) checkReadmeSections(ctx);
  if (on("packed-exports")) checkPublishExports(ctx);
  if (on("files")) checkFilesField(ctx);
  if (on("engines-floor")) checkEnginesFloor(ctx);
  if (on("action-pins")) checkActionPins(ctx);
  if (on("changeset-present")) checkChangesetPresent(ctx, o.base);

  const packedExports = on("packed-exports");
  const files = on("files");
  const apiDiff = on("api-diff");
  if (o.packedDir !== undefined && (packedExports || files || apiDiff)) {
    const tarballs: ReadonlyMap<string, TarballFiles> = await readPackedDir(ctx, o.packedDir, {
      packedExports,
      files,
    });
    checkTarballs(ctx, tarballs, { packedExports, files });
    if (apiDiff) await checkApiDiff(ctx, tarballs, o.registry);
  }
  return ok(ctx.report(checks));
}
