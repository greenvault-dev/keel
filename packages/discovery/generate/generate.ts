import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { parse } from "@babel/parser";
import {
  isRecord,
  keelNameOf,
  loadWorkspace,
  subpathOf,
  type Workspace,
} from "@keel-kit/toolkit-check";
import { PRIMITIVE_IDS } from "@keel-kit/ui-contracts";
import { catalogue } from "@keel-kit/ui-contracts/catalogue";
import { SPECIMENS } from "@keel-kit/ui-contracts/specimens";
import type { Example, PackageEntry, Reference } from "../src/types.ts";
import { COMPONENT_WORDS } from "./words.ts";

const root = resolve(import.meta.dirname, "../../..");
const read = (path: string) => readFileSync(resolve(root, path), "utf8");
// Follow public barrels only. Never load a target package or evaluate its initializers.
function declarations(ws: Workspace, file: string) {
  const seen = new Set<string>();
  const symbols = new Set<string>(),
    types = new Set<string>();
  function visit(path: string) {
    if (seen.has(path)) return;
    seen.add(path);
    const code = read(path);
    const tree = parse(code, {
      sourceType: "module",
      plugins: path.endsWith(".tsx") ? ["typescript", "jsx"] : ["typescript"],
    });
    for (const entry of tree.program.body) {
      if (entry.type === "ExportAllDeclaration") {
        const target = entry.source.value;
        if (target.startsWith(".")) visit(resolve(dirname(path), target));
        else {
          const pkg = ws.packages.find((p) => p.shortName === keelNameOf(ws, target));
          const exports = pkg?.json.exports;
          const source = isRecord(exports) ? exports[subpathOf(ws, target)] : undefined;
          if (!pkg || !isRecord(source) || typeof source["keel-source"] !== "string")
            throw new Error("Missing export " + target);
          visit(resolve(root, pkg.dir, source["keel-source"]));
        }
      }
      if (entry.type === "ExportDefaultDeclaration") symbols.add("default");
      if (entry.type !== "ExportNamedDeclaration") continue;
      for (const s of entry.specifiers) {
        const name = s.exported.type === "Identifier" ? s.exported.name : s.exported.value;
        symbols.add(name);
        if (
          entry.exportKind === "type" ||
          (s.type === "ExportSpecifier" && s.exportKind === "type")
        )
          types.add(name);
      }
      const d = entry.declaration;
      if (d?.type === "VariableDeclaration") {
        for (const v of d.declarations) if (v.id.type === "Identifier") symbols.add(v.id.name);
      } else if (d && "id" in d && d.id?.type === "Identifier") {
        symbols.add(d.id.name);
        if (d.type === "TSInterfaceDeclaration" || d.type === "TSTypeAliasDeclaration")
          types.add(d.id.name);
      }
    }
  }
  visit(file);
  return { symbols: [...symbols].toSorted(), types: [...types].toSorted() };
}

export function generate(): Reference {
  const loaded = loadWorkspace(root);
  if (!loaded.ok) throw new Error(loaded.error.message);
  const ws = loaded.value;
  if (ws.loadFindings.length) throw new Error(JSON.stringify(ws.loadFindings));
  const {
    map,
    publisher: { scope },
    catalogs,
  } = ws;
  const manifests = new Map(ws.packages.map((p) => [p.json.name, p]));
  const names = new Set(map.map((p) => p.name));
  if (names.size !== map.length) throw new Error("Duplicate package map entry");
  for (const { shortName: name } of ws.packages)
    if (!names.has(name)) throw new Error("Missing package map entry: " + name);
  const current = map.find((p) => p.name === "discovery");
  if (!current) throw new Error("Missing discovery map entry");
  const examples: Example[] = [];
  function documentation(dir: string, name: string) {
    const readme = read(resolve(dir, "README.md")).trim();
    if (!readme) throw new Error("Empty README for " + name);
    for (const [, link] of readme.matchAll(/\]\(([^)]+)\)/g)) {
      if (!link || /^\w+:/.test(link)) continue;
      const [path, anchor] = link.split("#");
      const file = resolve(dir, path || "README.md");
      if (
        !existsSync(file) ||
        (anchor &&
          ![...read(file).matchAll(/^#+ (.+)$/gm)].some(
            (m) =>
              m[1]
                ?.toLowerCase()
                .replace(/[^\w -]/g, "")
                .replaceAll(" ", "-") === anchor,
          ))
      )
        throw new Error("Broken README link in " + name + ": " + link);
    }
    for (const match of readme.matchAll(/^```([\w-]*)[^\n]*\n([\s\S]*?)^```[ \t]*$/gm)) {
      const code = match[2]?.trim();
      if (code) examples.push({ package: name, language: match[1] || "text", code });
    }
    return readme;
  }
  const packages = map.map((row): PackageEntry => {
    const { name, purpose, domain, layer, wave, dependsOn: dependencies } = row;
    const dependsOn = dependencies.map((d) => d.name);
    for (const dep of dependsOn)
      if (!names.has(dep)) throw new Error(name + " references missing package " + dep);
    const packageName = row.home === "keel" ? scope + "/" + name : name;
    const base = {
      home: row.home,
      name,
      purpose,
      use: row.use ?? null,
      words: row.words ?? [],
      domain,
      layer,
      wave,
      dependencies,
      dependsOn,
      packageName,
    };
    const pkg = manifests.get(packageName);
    const dir = pkg && resolve(root, pkg.dir);
    if (!dir && row.home === "keel" && wave <= current.wave)
      throw new Error("Missing implementation " + name);
    if (!dir) {
      const native = /^native\/[a-z][a-z0-9-]*$/.test(row.home);
      return {
        ...base,
        distribution: row.home === "keel" ? "design" : native ? "native" : "external",
        readme: native ? documentation(resolve(root, row.home), name) : "",
        version: null,
        node: null,
        peers: {},
        optionalPeers: [],
        exports: [],
      };
    }
    const manifest = pkg?.json;
    if (!manifest?.version || (!manifest.private && !isRecord(manifest.exports)))
      throw new Error("Missing version or exports for " + name);
    const readme = documentation(dir, name);
    const exports = Object.entries(isRecord(manifest.exports) ? manifest.exports : {})
      .filter(([path]) => path !== "./package.json")
      .map(([path, target]) => {
        const platform = pkg?.keel?.platforms[path];
        const relative = isRecord(target) ? target["keel-source"] : target;
        if (typeof relative !== "string")
          throw new Error("Missing source for " + name + " " + path);
        const file = resolve(dir, relative);
        if (!platform || !existsSync(file)) throw new Error("Broken export " + name + " " + path);
        return {
          path,
          platform,
          ...(typeof target === "string" ? { symbols: [], types: [] } : declarations(ws, file)),
        };
      });
    const peers: Record<string, string> = {};
    for (const [key, spec] of Object.entries(manifest.peerDependencies ?? {})) {
      const version = manifests.get(key)?.json.version;
      let range: string | undefined = spec;
      if (spec === "catalog:peers") range = catalogs.get("peers")?.get(key);
      if (spec === "workspace:^") range = version && "^" + version;
      if (!range) throw new Error("Missing peer range " + key);
      peers[key] = range;
    }
    const optionalPeers = Object.entries(manifest.peerDependenciesMeta ?? {})
      .filter(([, meta]) => meta.optional)
      .map(([key]) => key);
    return {
      ...base,
      distribution: manifest.private ? "tool" : "package",
      version: manifest.version,
      readme,
      exports,
      node: manifest.engines?.node ?? null,
      peers,
      optionalPeers,
    };
  });
  for (const entry of packages) {
    if ((entry.distribution === "package" || entry.distribution === "native") && !entry.use)
      throw new Error("Missing use in the package map for " + entry.name);
    if (entry.distribution === "package" && !examples.some((e) => e.package === entry.name))
      throw new Error("Missing example in " + entry.name);
    for (const match of entry.readme.matchAll(
      /(?:import\s+(?:type\s+)?\{([^{}]*)\}\s+from\s+|from\s+|import\s*\(?\s*)["']([^"']+)["']/g,
    )) {
      const spec = match[2];
      if (!spec?.startsWith(scope + "/")) continue;
      const name = keelNameOf(ws, spec);
      const path = subpathOf(ws, spec);
      const target = packages.find((p) => p.name === name)?.exports.find((e) => e.path === path);
      if (!target) throw new Error("Broken import in " + entry.name + ": " + spec);
      for (const binding of match[1]?.split(",") ?? []) {
        const symbol = binding
          .trim()
          .replace(/^type /, "")
          .split(/\s/)[0];
        if (symbol && !target.symbols.includes(symbol))
          throw new Error("Broken example in " + entry.name + ": " + spec + " " + symbol);
      }
    }
  }
  const { primitives: components, ...metadata } = catalogue();
  if (PRIMITIVE_IDS.some((id) => !components.some((c) => c.id === id)))
    throw new Error("Incomplete UI catalogue");
  for (const c of components) {
    if (
      !c.examples.length ||
      c.examples.some((name) => !SPECIMENS.some((s) => s.id === c.id && s.name === name))
    )
      throw new Error("Broken specimen reference " + c.id);
  }
  // Callbacks cannot cross JSON. Show their positions alongside the actual data.
  const specimens = Object.fromEntries(
    SPECIMENS.map(({ name, props, how }) => [
      name,
      {
        props: JSON.parse(
          JSON.stringify(props, (_, v: unknown) => (typeof v === "function" ? "[callback]" : v)),
        ) as unknown,
        how,
      },
    ]),
  );
  return {
    schemaVersion: 1,
    specimens,
    packages,
    examples,
    components,
    componentWords: COMPONENT_WORDS,
    catalogue: metadata,
  };
}
