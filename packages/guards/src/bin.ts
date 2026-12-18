#!/usr/bin/env node
import { printVersion } from "./leak-scan/version.ts";

const args = process.argv.slice(2);
if (args.length === 1 && args[0] === "--version") process.exitCode = printVersion();
else {
  const { main } = await import("./cli.ts");
  process.exitCode = await main(args);
}
