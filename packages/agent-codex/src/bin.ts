#!/usr/bin/env node
import { parseArgs } from "node:util";
import manifest from "../package.json" with { type: "json" };

if (process.argv.length === 3 && process.argv[2] === "--version") console.log(manifest.version);
else {
  const { formatSnapshot } = await import("@keel-kit/agent-contract/testing/snapshot");
  const { probeContract } = await import("./probe.ts");
  const { values } = parseArgs({
    options: {
      candidate: { type: "string" },
      cache: { type: "string" },
      snapshot: { type: "boolean" },
    },
  });
  const live = await probeContract({
    ...(values.candidate ? { candidate: values.candidate } : {}),
    ...(values.cache ? { cacheRoot: values.cache } : {}),
  });
  process.stdout.write(values.snapshot ? formatSnapshot(live) : JSON.stringify(live) + "\n");
}
