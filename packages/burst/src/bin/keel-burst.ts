#!/usr/bin/env node
// keel-burst [options] [--] <command> [args...]: see USAGE. An unexpected fault is exit 125.
import manifest from "../../package.json" with { type: "json" };

if (process.argv.length === 3 && process.argv[2] === "--version") console.log(manifest.version);
else
  try {
    const { burstCli } = await import("../cli.ts");
    process.exitCode = await burstCli(process.argv.slice(2), {
      env: process.env,
      cwd: process.cwd(),
      stdout: (line) => console.log(line),
      stderr: (line) => console.error(line),
    });
  } catch (e) {
    console.error(
      `burst: stopped by a fault in keel-burst: ${e instanceof Error ? e.message : String(e)}`,
    );
    process.exitCode = 125;
  }
