#!/usr/bin/env node
/// <reference types="node" />
import manifest from "../../package.json" with { type: "json" };

if (process.argv.length === 3 && process.argv[2] === "--version") console.log(manifest.version);
else {
  const { main } = await import("./cli.ts");
  process.exitCode = await main(process.argv.slice(2), {
    cwd: process.cwd(),
    out: (text) => process.stdout.write(text),
    err: (text) => process.stderr.write(text),
  });
}
