import { readFileSync, writeFileSync } from "node:fs";
import { data } from "./live.ts";

const output = new URL("../dist/reference.js", import.meta.url);
const source = "export const data = " + JSON.stringify(data) + ";\n";
if (process.argv.includes("--check")) {
  if (readFileSync(output, "utf8") !== source)
    throw new Error("Discovery reference drifted. Rebuild @keel-kit/discovery.");
} else writeFileSync(output, source);
console.log(
  `Reference v${data.schemaVersion}: ${data.packages.length} entries, ${data.components.length} components, ${data.examples.length} examples`,
);
