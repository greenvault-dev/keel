#!/usr/bin/env node
// keel-test-gate [--pool <name> | --pool global] [--keep-dashes] [--] <command> [args...]
// Runs the command under the repository's machine lock; see runGated. An unexpected fault is exit 2.
import { homedir } from "node:os";
import manifest from "../../package.json" with { type: "json" };

if (process.argv.length === 3 && process.argv[2] === "--version") console.log(manifest.version);
else
  try {
    const { keelPaths } = await import("@keel-kit/base/paths");
    const { runGated } = await import("../run.ts");
    process.exitCode = await runGated(process.argv.slice(2), {
      paths: keelPaths(process.env, { home: homedir() }),
    });
  } catch (e) {
    const text = e instanceof Error ? e.message : String(e);
    process.stderr.write(
      `keel-test-gate: stopped by an unexpected error, a fault in keel-test-gate: ${text.split("\n")[0] ?? text}\n`,
    );
    process.exitCode = 2;
  }
