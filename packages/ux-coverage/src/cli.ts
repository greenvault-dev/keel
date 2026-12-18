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
  importBatch,
  initialize,
  initializeComparisons,
  readCoverage,
  readProject,
  referenceDirectory,
} from "./node.ts";

import { exportReport, type Snapshot, snapshot, toolVersion } from "./snapshot.ts";

const usage = `keel-ux <command> [--dir project/relative/path] (default ${DEFAULT_DIRECTORY})
  --version                    Print the installed UX coverage version
  init                         Create an example catalogue once
  init-comparisons             Create an editable example comparisons.json once
  record <variant> <json|->    Append one action, reading - from stdin
  compare <mapping> <dimension> <json|->   Append an assessment or decision
  import <json|-> [--dry-run]  Validate and append a linked batch once
  export <path.html>           Save a new self-contained offline dashboard
  affected <paths...>          List active variants watching changed paths
  changed <build> <reviewer> <paths...>   Flag affected variants for revisit
  check                        Validate catalogue, immutable records and links
  report                       Print the complete coverage report as JSON
  dashboard                    Serve the read-only local dashboard until interrupted

Use --check-evidence with check, report, dashboard or export for local file status.
Use --embed <path> once per local PNG or JPEG with dashboard or export.
Use --reference <id> with init, record, affected, changed, check or report to target an independent catalogue.

Example action (adapt to your own runtime)
  {"kind":"review","reviewer":"reader-a","build":"r1","runtime":"desktop browser","screens":["library","details"],"outcome":"verified","summary":"Opened a saved item from search."}
Use replaces with explicit record IDs when revisiting work. See the package README for action formats and comparison mappings.`;

function dashboard(dir: string, inspect: boolean, embed: string[]) {
  let host = "";
  const server = createServer((req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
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
      res.setHeader("Content-Type", "application/json");
      try {
        res.statusCode = result.ok ? 200 : 422;
        res.end(
          JSON.stringify(
            result.ok ? snapshot(result.value, inspect, embed) : { message: result.error.message },
          ),
        );
      } catch (e) {
        res.statusCode = 422;
        res.end(
          JSON.stringify({ message: e instanceof Error ? e.message : "Cannot read evidence" }),
        );
      }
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
function check(report: Snapshot) {
  evidenceStatus(report);
  console.log("Valid coverage records. This catalogue only. " + summary(report));
  const comparisons = report.comparisons;
  if (!comparisons) return;
  console.log("All catalogues. " + count(comparisons.overall.openFindings, "open finding") + ".");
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
function evidenceStatus(report: Snapshot) {
  for (const [path, item] of Object.entries(report.artifacts ?? {}))
    console.error(item.status + " · " + path);
}
function action(data: string): unknown {
  return JSON.parse(data === "-" ? readFileSync(0, "utf8") : data);
}
function main() {
  if (process.argv.length === 3 && process.argv[2] === "--version") {
    console.log(toolVersion);
    return;
  }
  const {
    values,
    positionals: [cmd, ...args],
  } = parseArgs({
    options: {
      dir: { type: "string", default: DEFAULT_DIRECTORY },
      reference: { type: "string" },
      "dry-run": { type: "boolean" },
      "check-evidence": { type: "boolean" },
      embed: { type: "string", multiple: true },
      help: { type: "boolean", short: "h" },
    },
    allowPositionals: true,
  });
  if (!cmd || values.help) {
    console.log(usage);
    return;
  }
  const inspect = values["check-evidence"] ?? false;
  const embed = values.embed ?? [];
  if (
    (inspect && !["check", "report", "dashboard", "export"].includes(cmd)) ||
    (embed.length && !["dashboard", "export"].includes(cmd)) ||
    (values["dry-run"] && cmd !== "import")
  )
    throw new Error(usage);
  let dir = values.dir;
  if (values.reference !== undefined) {
    if (!["init", "record", "affected", "changed", "check", "report"].includes(cmd))
      throw new Error(usage);
    const path = referenceDirectory(dir, values.reference);
    if (!path.ok) return fail(path.error);
    dir = path.value;
  }
  const [target, second, third] = args;
  if (cmd === "import" && target && args.length === 1) {
    output(importBatch(".", dir, action(target), values["dry-run"] ?? false), (receipt) =>
      console.log(JSON.stringify(receipt, null, 2)),
    );
    return;
  }
  if (cmd === "export" && target && args.length === 1) {
    output(readProject(".", dir), (report) => {
      const data = snapshot(report, inspect, embed);
      evidenceStatus(data);
      exportReport(data, target);
      console.log("Saved offline dashboard to " + target);
    });
    return;
  }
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
      output(read(".", dir), (r) => check(snapshot(r, inspect, embed)));
      break;
    case "report":
      output(read(".", dir), (r) =>
        console.log(JSON.stringify(snapshot(r, inspect, embed), null, 2)),
      );
      break;
    case "dashboard":
      output(readProject(".", dir), (r) => {
        evidenceStatus(snapshot(r, inspect, embed));
        dashboard(dir, inspect, embed);
      });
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
