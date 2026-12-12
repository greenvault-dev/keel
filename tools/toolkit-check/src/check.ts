// checkToolkit: every check over one workspace, its packed tarballs and the registry.
import { ok, type Result } from "@keel-kit/result";
import { checkChangesetPresent } from "./checks/changesets.ts";
import {
  checkFakeOwner,
  checkLayering,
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
import { checkApiDiff, checkTarballs, readPackedDir } from "./checks/packed.ts";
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
import type { TarballFiles } from "./tarball.ts";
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
export async function checkToolkit(
  root: string,
  o: ToolkitCheckOptions,
): Promise<Result<ToolkitReport, ToolkitCheckFailure>> {
  const loaded = loadWorkspace(root);
  if (!loaded.ok) return loaded;
  const ctx = createContext(loaded.value);
  const checks = o.checks ?? TOOLKIT_CHECKS;
  const on = (id: ToolkitCheckId): boolean => checks.includes(id);

  if (on("manifest")) checkManifest(ctx);
  if (on("unique-names")) checkUniqueNames(ctx);
  if (on("publisher")) checkPublisher(ctx);
  if (on("map-deps")) checkMapDeps(ctx);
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
  if (packedExports || files || apiDiff) {
    const tarballs: ReadonlyMap<string, TarballFiles> = readPackedDir(ctx, o.packedDir, {
      packedExports,
      files,
    });
    checkTarballs(ctx, tarballs, { packedExports, files });
    if (apiDiff) await checkApiDiff(ctx, tarballs, o.registry);
  }
  return ok(ctx.report(checks));
}
