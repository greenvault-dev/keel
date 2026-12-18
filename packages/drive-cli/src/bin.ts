#!/usr/bin/env node
import manifest from "../package.json" with { type: "json" };

if (process.argv.length === 3 && process.argv[2] === "--version") console.log(manifest.version);
else {
  const { main } = await import("./index.ts");

  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v;
  process.exitCode = await main(process.argv.slice(2), env);
}
