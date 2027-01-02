#!/usr/bin/env node
import manifest from "../../package.json" with { type: "json" };
import { reference, search } from "../index.ts";
import { adoption } from "./adoption.ts";

const usage = `keel <command> [--json]
  --version              Print the installed discovery version
  search <words...>      Find packages, components and examples
  describe <package>     Show API, platforms and compatibility
  dependencies <package> Show direct edges and reverse dependencies
  components             List UI primitives
  component <id>         Inspect props, events, states and recipes
  examples [package|id]  Read snippets or find a UI specimen
  adoption [package]     Read local installation and project decisions
  docs [package]         Read package documentation or start here

Try keel search streaming chat with approvals
    keel search passkey authentication
In a toolkit checkout, run pnpm guide for the interactive guide.`;
const { packages, components, examples } = reference;
const argv = process.argv.slice(2);
const json = argv.includes("--json");
const [command, ...args] = argv.filter((a) => a !== "--json");
const name = args[0];
function pkg() {
  const p = packages.find((row) => row.name === name || row.packageName === name);
  if (!p) throw new Error("Expected a known package. Try keel search <words>.");
  return p;
}
function component() {
  const c = components.find(
    (row) =>
      row.id.toLowerCase() === name?.toLowerCase() ||
      row.component.toLowerCase() === name?.toLowerCase(),
  );
  if (!c) throw new Error("Expected a known component. Try keel components.");
  return c;
}
function show(data: unknown, text: string) {
  console.log(json ? JSON.stringify(data) : text);
}
function run() {
  if (command !== "search" && args.length > 1) throw new Error(usage);
  switch (command) {
    case "--version":
      if (args.length) throw new Error(usage);
      return show({ name: manifest.name, version: manifest.version }, manifest.version);
    case undefined:
    case "--help":
    case "-h":
    case "help":
      return show({ usage }, usage);
    case "search": {
      if (!args.join(" ").trim()) throw new Error("Expected search words.");
      const hits = search(args.join(" "));
      return show(
        hits,
        hits.map((h) => `${h.kind}  ${h.name} — ${h.summary}`).join("\n") ||
          "Keel has nothing for this. Try another word for the same thing, then use your project's own choice.",
      );
    }
    case "describe": {
      const p = pkg();
      const api = p.exports.map(
        (e) =>
          `${e.path} (${e.platform})  ${e.symbols.map((s) => (e.types.includes(s) ? "type " + s : s)).join(", ")}`,
      );
      const peers = Object.entries(p.peers).map(
        ([k, v]) => k + " " + v + (p.optionalPeers.includes(k) ? " (optional)" : ""),
      );
      return show(
        p,
        [
          p.packageName + " " + (p.version ?? p.distribution),
          (p.distribution === "external" || p.distribution === "native") && p.home,
          p.distribution === "tool" && "Workspace tool only",
          p.use,
          p.purpose,
          `${p.layer} · ${p.domain} · wave ${p.wave}`,
          p.node && "Node " + p.node,
          peers.length ? "Peers: " + peers.join(", ") : "",
          ...api,
        ]
          .filter(Boolean)
          .join("\n"),
      );
    }
    case "dependencies": {
      const p = pkg();
      const usedBy = packages.filter((q) => q.dependsOn.includes(p.name)).map((q) => q.name);
      const edges = p.dependencies.map((d) =>
        [d.name, d.optional && "(optional)", d.dev && "(dev)", d.only].filter(Boolean).join(" "),
      );
      return show(
        { name: p.name, dependsOn: p.dependsOn, dependencies: p.dependencies, usedBy },
        `${p.name} requires: ${edges.join(", ") || "none"}\nUsed by: ${usedBy.join(", ") || "none"}`,
      );
    }
    case "components":
      if (name) throw new Error("Try keel component <id>.");
      return show(
        components,
        components.map((c) => c.component + " (" + c.id + ") — " + c.summary).join("\n"),
      );
    case "component": {
      const c = component();
      const props = [...c.props, ...c.members.flatMap((m) => m.props)].map(
        (p) => `  ${p.name}${p.optional ? "?" : ""}: ${p.type} — ${p.doc}`,
      );
      return show(
        c,
        [
          c.component + " — " + c.summary,
          "States: " + c.states.join(", "),
          ...c.recipe.map((r) => r.param + ": " + r.values.join(", ")),
          "Events: " + c.events.map((e) => e.name + " (" + e.prop + ")").join(", "),
          "Props:",
          ...new Set(props),
          "Examples: " + c.examples.join(", "),
        ].join("\n"),
      );
    }
    case "examples": {
      const rows =
        name && !packages.some((p) => p.name === name || p.packageName === name)
          ? component().examples.map((specimen) => ({
              package: "ui-contracts",
              language: "ts",
              specimen,
              ...reference.specimens[specimen],
              code: `import { SPECIMENS } from "@keel-kit/ui-contracts/specimens";\nconst sample = SPECIMENS.find(s => s.name === ${JSON.stringify(specimen)});\n// sample.props\n// ${JSON.stringify(reference.specimens[specimen]?.props)}${reference.specimens[specimen]?.how ? "\n// " + reference.specimens[specimen]?.how : ""}`,
            }))
          : name
            ? examples.filter((e) => e.package === pkg().name)
            : examples;
      return show(
        rows,
        rows.map((e) => e.package + " (" + e.language + ")\n" + e.code).join("\n\n") ||
          "No examples.",
      );
    }
    case "adoption": {
      const rows = adoption(name ? [pkg()] : packages, process.cwd());
      return show(
        rows,
        rows
          .map((r) =>
            [
              r.package,
              r.status,
              r.distribution === "design" && "(design)",
              r.version,
              r.decision && "decision=" + r.decision.status,
              r.decision?.reason,
              r.decision?.issue,
            ]
              .filter(Boolean)
              .join(" "),
          )
          .join("\n") || "No installable packages.",
      );
    }
    case "docs": {
      if (!name) return show({ schemaVersion: reference.schemaVersion, usage }, usage);
      const p = pkg();
      const fallback = p.distribution === "external" ? p.home : p.distribution;
      return show(
        { name: p.name, readme: p.readme, distribution: p.distribution, home: p.home },
        p.readme || p.purpose + " (" + fallback + ")",
      );
    }
    default:
      throw new Error(usage);
  }
}
try {
  run();
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  if (json) console.log(JSON.stringify({ error: message }));
  else console.error(message);
  process.exitCode = 1;
}
