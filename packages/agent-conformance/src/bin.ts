#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import manifest from "../package.json" with { type: "json" };

if (process.argv.length === 3 && process.argv[2] === "--version") console.log(manifest.version);
else {
  const { ContractSnapshotSchema, checkSnapshot } = await import("./snapshot.ts");
  try {
    const [file, input] = process.argv.slice(2);
    if (!file || !input) throw new Error("Usage: keel-agent-snapshot committed.json live.json");
    const result = checkSnapshot({
      file: pathToFileURL(file),
      live: ContractSnapshotSchema.parse(JSON.parse(readFileSync(input, "utf8"))),
      env: process.env,
    });
    if (!result.ok) {
      const e = result.error;
      console.error(e.message, e.kind === "drift" ? e.diff : "");
      process.exitCode = e.kind === "drift" ? 1 : 2;
    }
  } catch (e) {
    console.error(String(e));
    process.exitCode = 2;
  }
}
