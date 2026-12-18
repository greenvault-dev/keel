#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import manifest from "../package.json" with { type: "json" };

if (process.argv.length === 3 && process.argv[2] === "--version") console.log(manifest.version);
else {
  const { ContractSnapshotSchema, diffSnapshot, formatDiff, formatSnapshot, isEmptyDiff } =
    await import("@keel-kit/agent-contract/testing/snapshot");
  const { probeContract } = await import("./probe.ts");
  const { values } = parseArgs({
    options: {
      candidate: { type: "string" },
      snapshot: { type: "boolean" },
      isolation: { type: "boolean" },
      limits: { type: "boolean" },
      cache: { type: "string" },
    },
  });
  const live = await probeContract({
    ...(values.candidate ? { candidate: values.candidate } : {}),
    ...(values.cache ? { cacheRoot: values.cache } : {}),
  });
  if (values.snapshot) process.stdout.write(formatSnapshot(live));
  else {
    const committed = ContractSnapshotSchema.parse(
      JSON.parse(readFileSync(new URL("../contract.json", import.meta.url), "utf8")),
    );
    const diff = diffSnapshot(committed, live);
    if (values.isolation) console.log(live.sections["isolation"]);
    if (values.limits) console.log(live.sections["limits"]);
    if (!isEmptyDiff(diff)) {
      console.error(formatDiff(diff));
      process.exitCode = 1;
    } else console.log("Contract matches", live.version);
  }
}
