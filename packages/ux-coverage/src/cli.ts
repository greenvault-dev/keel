#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { parseArgs } from "node:util";
import { isSafeRelativePath } from "@keel-kit/base";
import { count } from "./count.ts";
import { type Checked, type CoverageFailure, matchesChange, type Report } from "./index.ts";
import {
  appendComparison,
  appendRecord,
  DEFAULT_DIRECTORY,
  initialize,
  initializeComparisons,
  type ProjectReport,
  readCoverage,
  readProject,
  referenceDirectory,
} from "./node.ts";

const usage = `keel-ux <command> [--dir project/relative/path] (default ${DEFAULT_DIRECTORY})
  init                         Create an example catalogue once
  init-comparisons             Create an editable example comparisons.json once
  record <variant> <json|->    Append one action, reading - from stdin
  compare <mapping> <dimension> <json|->   Append an assessment or decision
  affected <paths...>          List active variants watching changed paths
  changed <build> <reviewer> <paths...>   Flag affected variants for revisit
  check                        Validate catalogue, immutable records and links
  report                       Print the complete coverage report as JSON
  dashboard                    Serve the read-only local dashboard until interrupted

Use --reference <id> with init, record, affected, changed, check or report to target an independent catalogue.

Example action (adapt to your own runtime)
  {"kind":"review","reviewer":"reader-a","build":"r1","runtime":"desktop browser","screens":["library","details"],"outcome":"verified","summary":"Opened a saved item from search."}
Use replaces with explicit record IDs when revisiting work. See the package README for action formats and comparison mappings.`;

function dashboard(dir: string) {
  let host = "";
  const server = createServer((req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
    );
    if (
      req.headers.host !== host ||
      req.method !== "GET" ||
      (req.headers.origin && req.headers.origin !== "http://" + host)
    ) {
      res.writeHead(403).end();
      return;
    }
    const route = req.url?.split("?")[0] ?? "";
    if (route === "/report.json") {
      const result = readProject(".", dir);
      res.writeHead(result.ok ? 200 : 422, { "Content-Type": "application/json" });
      res.end(JSON.stringify(result.ok ? result.value : { message: result.error.message }));
      return;
    }
    const asset = route === "/" ? "index.html" : route.slice(1);
    if (route !== "/" && !/^assets\/[a-zA-Z0-9._-]+\.(js|css)$/.test(asset)) {
      res.writeHead(404).end();
      return;
    }
    try {
      const data = readFileSync(new URL("./dashboard/" + asset, import.meta.url));
      res.setHeader(
        "Content-Type",
        asset.endsWith(".js")
          ? "text/javascript"
          : asset.endsWith(".css")
            ? "text/css"
            : "text/html; charset=utf-8",
      );
      res.end(data);
    } catch {
      res.writeHead(404).end();
    }
  });
  server.listen(0, "127.0.0.1", () => {
    const address = server.address();
    if (address && typeof address !== "string") {
      host = address.address + ":" + address.port;
      console.log("UX coverage http://" + host + "/");
    }
  });
}
function fail(error: CoverageFailure) {
  console.error(error.message);
  process.exitCode = error.kind === "io" ? 2 : 1;
}
function output<T>(r: Checked<T>, success: (value: T) => void) {
  if (r.ok) success(r.value);
  else fail(r.error);
}
function summary(report: Report) {
  return (
    [
      count(report.rows.length, "variant"),
      count(report.conflicts, "conflict"),
      count(report.openFindings, "open finding"),
    ].join(", ") + "."
  );
}
function check(report: ProjectReport) {
  console.log("Valid coverage records. " + summary(report));
  const comparisons = report.comparisons;
  if (!comparisons) return;
  for (const [id, reference] of Object.entries(comparisons.references)) {
    console.log("Reference " + id + ". " + summary(reference));
  }
  console.log(
    "Valid comparisons. " +
      count(comparisons.conflicts, "conflict") +
      ", " +
      comparisons.revisit +
      " to revisit.",
  );
}
function action(data: string): unknown {
  return JSON.parse(data === "-" ? readFileSync(0, "utf8") : data);
}
function main() {
  const {
    values,
    positionals: [cmd, ...args],
  } = parseArgs({
    options: {
      dir: { type: "string", default: DEFAULT_DIRECTORY },
      reference: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
    allowPositionals: true,
  });
  if (!cmd || values.help) {
    console.log(usage);
    return;
  }
  let dir = values.dir;
  if (values.reference !== undefined) {
    if (!["init", "record", "affected", "changed", "check", "report"].includes(cmd))
      throw new Error(usage);
    const path = referenceDirectory(dir, values.reference);
    if (!path.ok) return fail(path.error);
    dir = path.value;
  }
  const [target, second, third] = args;
  if (cmd === "record" && target && second && args.length === 2) {
    output(appendRecord(".", target, action(second), { dir }), (e) =>
      console.log(JSON.stringify(e)),
    );
    return;
  }
  if (cmd === "compare" && target && second && third && args.length === 3) {
    output(appendComparison(".", target, second, action(third), { dir }), (e) =>
      console.log(JSON.stringify(e)),
    );
    return;
  }
  if (cmd === "affected" || cmd === "changed") {
    const files = cmd === "changed" ? args.slice(2) : args;
    if (!files.length || !files.every(isSafeRelativePath)) throw new Error(usage);
    output(readCoverage(".", dir), (report) => {
      const affected = report.rows.filter(
        (r) => !r.variant.retired && matchesChange(r.variant, files),
      );
      if (cmd === "affected") {
        console.log(JSON.stringify(affected.map((r) => r.variant.id)));
        return;
      }
      for (const row of affected) {
        const targets = files.filter((f) => matchesChange(row.variant, [f]));
        const added = appendRecord(
          ".",
          row.variant.id,
          {
            kind: "change",
            build: args[0],
            reviewer: args[1],
            summary: "Changed " + targets.join(", "),
          },
          { dir },
        );
        output(added, (e) => console.log(JSON.stringify(e)));
        if (!added.ok) return;
      }
    });
    return;
  }
  if (args.length) throw new Error(usage);
  const read = values.reference === undefined ? readProject : readCoverage;
  switch (cmd) {
    case "init":
      output(initialize(".", dir), () =>
        console.log("Edit " + dir + "/catalogue.json to define your journeys."),
      );
      break;
    case "init-comparisons":
      output(initializeComparisons(".", dir), () =>
        console.log(
          "Edit " +
            dir +
            "/comparisons.json to map your journeys. The example uses init --reference sample.",
        ),
      );
      break;
    case "check":
      output(read(".", dir), check);
      break;
    case "report":
      output(read(".", dir), (r) => console.log(JSON.stringify(r, null, 2)));
      break;
    case "dashboard":
      output(readProject(".", dir), () => dashboard(dir));
      break;
    default:
      throw new Error(usage);
  }
}
try {
  main();
} catch (e) {
  console.error(
    e instanceof SyntaxError ? "Expected a JSON action" : e instanceof Error ? e.message : usage,
  );
  process.exitCode = 2;
}
