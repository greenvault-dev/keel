#!/usr/bin/env node
// `pnpm changeset:status [<base>]`: Changesets' own status since the base (default HEAD^1). It refuses every change
// without a pending changeset, a version commit included, so that one is compared with itself and only the release plan is checked.
import { spawnSync } from "node:child_process";
import { isVersionCommit } from "./checks/changesets.ts";
import { loadWorkspace } from "./workspace.ts";

const base = process.argv[2] ?? "HEAD^1";
const ws = loadWorkspace(process.cwd());
if (!ws.ok) {
  console.error(`changeset-status: ${ws.error.message}`);
  process.exitCode = 2;
} else {
  const versioned = isVersionCommit(
    ws.value.root,
    base,
    ws.value.packages.map((p) => p.dir),
  );
  if (versioned) console.log(`changeset-status: version commit since ${base}`);
  const since = versioned ? "HEAD" : base;
  const run = spawnSync("changeset", ["status", `--since=${since}`], { stdio: "inherit" });
  if (run.error !== undefined) console.error(`changeset-status: ${run.error.message}`);
  process.exitCode = run.status ?? 2;
}
