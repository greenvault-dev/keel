// Measures the typecheck cost of a large catalog: generates a 5-key and a 500-key namespace (with a
// full translation and one msg() call per key) under the temp folder, runs tsc --extendedDiagnostics
// on each and prints the medians.
//
//   node packages/copy/test/support/catalog-cost.ts               five runs each, a table
//   node packages/copy/test/support/catalog-cost.ts --runs 3 --budget
//
// A step of the CI check job runs the second form through the package's catalog-cost script, so CI
// records the cost on every run, in the job summary on GitHub Actions. --budget fails when the
// instantiations the 500 keys add pass INSTANTIATION_BUDGET: a regression in the template-literal types
// then turns the check red. Times are recorded, never asserted; the instantiation count is the same on
// every machine.
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

/** The most instantiations 500 keys may add over 5 keys; about 57,000 when this was set. */
const INSTANTIATION_BUDGET = 100_000;

const { values: flags } = parseArgs({
  options: { runs: { type: "string", default: "5" }, budget: { type: "boolean", default: false } },
});
const runCount = Number(flags.runs);
if (!Number.isInteger(runCount) || runCount < 1)
  throw new Error(`--runs ${flags.runs}: not a count`);

const pkg = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const tsc = join(
  dirname(createRequire(import.meta.url).resolve("typescript/package.json")),
  "bin",
  "tsc",
);

function source(n: number): string {
  const messages: string[] = [];
  const de: string[] = [];
  const calls: string[] = [];
  for (let i = 0; i < n; i++) {
    const k = `key${i}`;
    const r = i % 20;
    if (r < 14) {
      const ph = [" ", " {name}", " {name} and {other}"][i % 3]?.trimEnd() ?? "";
      messages.push(`${k}: "Message ${i}${ph}",`);
      de.push(`${k}: "Nachricht ${i}${ph}",`);
      const args =
        ph === "" ? "" : ph.includes("other") ? ', { name: "a", other: 1 }' : ', { name: "a" }';
      calls.push(`msg(ns, "${k}"${args}),`);
    } else if (r < 17) {
      messages.push(
        `${k}: { plural: "count", forms: { one: "{count} item", other: "{count} items" } },`,
      );
      de.push(`${k}: { plural: "count", forms: { one: "{count} Ding", other: "{count} Dinge" } },`);
      calls.push(`msg(ns, "${k}", { count: 2 }),`);
    } else if (r < 19) {
      messages.push(`${k}: { select: "kind", cases: { a: "A {name}", b: "B", c: "C" } },`);
      de.push(`${k}: { select: "kind", cases: { a: "A {name}", b: "B", c: "C" } },`);
      calls.push(`msg(ns, "${k}", { kind: "b", name: "x" }),`);
    } else {
      messages.push(`${k}: { rich: "See <link>terms</link> for {name}." },`);
      de.push(`${k}: { rich: "Siehe <link>Bedingungen</link> für {name}." },`);
      calls.push(`msg(ns, "${k}", { name: "x" }),`);
    }
  }
  return `import { type CopyNamespace, defineCopy, type MessageRef, msg } from "${pkg}/src/index.ts";
const messages = {\n${messages.join("\n")}\n} as const;
export const ns: CopyNamespace<"big", typeof messages, never> = defineCopy({
  id: "big", baseLocale: "en", messages, translations: { de: {\n${de.join("\n")}\n} },
});
export const refs: readonly MessageRef[] = [\n${calls.join("\n")}\n];
`;
}

const tsconfig = {
  compilerOptions: {
    strict: true,
    target: "es2024",
    lib: ["es2024", "dom"],
    types: [],
    module: "nodenext",
    moduleResolution: "nodenext",
    noUncheckedIndexedAccess: true,
    exactOptionalPropertyTypes: true,
    verbatimModuleSyntax: true,
    isolatedDeclarations: true,
    declaration: true,
    allowImportingTsExtensions: true,
    noEmit: true,
    skipLibCheck: true,
    customConditions: ["keel-source"],
  },
  files: ["catalog.ts"],
};

function median(xs: number[]): number {
  return xs.toSorted((a, b) => a - b)[Math.floor(xs.length / 2)] ?? 0;
}

function measure(root: string, n: number): Record<string, number> {
  const dir = join(root, String(n));
  mkdirSync(dir);
  writeFileSync(join(dir, "package.json"), '{ "type": "module" }');
  writeFileSync(join(dir, "tsconfig.json"), JSON.stringify(tsconfig));
  writeFileSync(join(dir, "catalog.ts"), source(n));
  const runs = Array.from({ length: runCount }, () => {
    const out = execFileSync(process.execPath, [tsc, "-p", dir, "--extendedDiagnostics"], {
      encoding: "utf8",
    });
    const read = (label: string): number =>
      Number(new RegExp(`${label}:\\s+([\\d.]+)`).exec(out)?.[1]);
    return {
      types: read("Types"),
      instantiations: read("Instantiations"),
      memoryKb: read("Memory used"),
      checkMs: read("Check time") * 1000,
      totalMs: read("Total time") * 1000,
    };
  });
  return {
    keys: n,
    types: median(runs.map((r) => r.types)),
    instantiations: median(runs.map((r) => r.instantiations)),
    memoryKb: median(runs.map((r) => r.memoryKb)),
    checkMs: median(runs.map((r) => r.checkMs)),
    totalMs: median(runs.map((r) => r.totalMs)),
  };
}

function report(rows: readonly Record<string, number>[], added: number): string {
  const columns = ["keys", "types", "instantiations", "memoryKb", "checkMs", "totalMs"];
  return [
    `### Typecheck cost of a 500-key catalog (median of ${runCount})`,
    "",
    `| ${columns.join(" | ")} |`,
    `|${columns.map(() => "---").join("|")}|`,
    ...rows.map((r) => `| ${columns.map((c) => String(r[c])).join(" | ")} |`),
    "",
    `The 500 keys add ${added} instantiations; the budget is ${INSTANTIATION_BUDGET}.`,
    "",
  ].join("\n");
}

const root = mkdtempSync(join(tmpdir(), "copy-catalog-cost-"));
try {
  const small = measure(root, 5);
  const large = measure(root, 500);
  const added = (large.instantiations ?? 0) - (small.instantiations ?? 0);
  console.table([small, large]);
  console.log(
    `catalog cost: the 500 keys add ${added} instantiations (budget ${INSTANTIATION_BUDGET})`,
  );
  const summary = process.env.GITHUB_STEP_SUMMARY;
  if (summary !== undefined && summary !== "")
    appendFileSync(summary, report([small, large], added));
  if (flags.budget && !(added <= INSTANTIATION_BUDGET)) {
    console.error(`catalog cost: over budget (${added} > ${INSTANTIATION_BUDGET})`);
    process.exitCode = 1;
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}
