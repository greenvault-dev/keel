// Checks over manifests and READMEs: catalog-only, peer-foundation, readme-sections, and the static halves of
// packed-exports and files.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Context } from "../context.ts";
import { exportEntries } from "../sources.ts";
import {
  DEPENDENCY_FIELDS,
  isRecord,
  keelNameOf,
  SOURCE_CONDITION,
  scopePrefix,
} from "../workspace.ts";

const ZOD = "zod";

/** Every dependency spec comes from a catalog or the workspace; peers use `catalog:peers` or `workspace:^`. */
export function checkCatalogOnly(ctx: Context): void {
  const { ws } = ctx;
  const peers = ws.catalogs.get("peers");
  const defaults = ws.catalogs.get("default");
  for (const pkg of ws.packages) {
    const where = `${pkg.dir}/package.json`;
    for (const field of DEPENDENCY_FIELDS) {
      const peer = field === "peerDependencies";
      for (const [dep, spec] of Object.entries(pkg.json[field] ?? {})) {
        ctx.examine("catalog-only");
        if (keelNameOf(ws, dep) !== undefined) {
          const ok = peer
            ? spec === "workspace:^"
            : spec === "workspace:*" || spec === "workspace:^";
          if (!ok)
            ctx.find(
              "catalog-only",
              where,
              `${field}.${dep} is ${JSON.stringify(spec)}; a keel package is ${peer ? '"workspace:^"' : '"workspace:*"'}`,
            );
          continue;
        }
        if (peer) {
          if (spec !== "catalog:peers")
            ctx.find("catalog-only", where, `${field}.${dep} must be "catalog:peers"`);
          else if (peers?.has(dep) !== true)
            ctx.find("catalog-only", where, `${dep} is missing from the peers catalog`);
          continue;
        }
        if (spec !== "catalog:" && spec !== "catalog:default")
          ctx.find(
            "catalog-only",
            where,
            field !== "devDependencies" && dep === ZOD && !pkg.private
              ? `${field}.${dep} must come from a catalog; ${dep} is a caret peer (see peer-foundation), so it belongs in peerDependencies as "catalog:peers"`
              : `${field}.${dep} must come from the catalog ("catalog:")`,
          );
        else if (defaults?.has(dep) !== true)
          ctx.find("catalog-only", where, `${dep} is missing from the default catalog`);
      }
    }
  }
}

/** The packages keel takes as caret peers wherever they are used. */
export const FOUNDATION_PEERS: readonly string[] = ["result", "base", "log"];

/** result, base, log and zod are caret peers of every published package that uses them. */
export function checkPeerFoundation(ctx: Context): void {
  const { ws } = ctx;
  const peersCatalog = ws.catalogs.get("peers");
  const tracked = new Set([...FOUNDATION_PEERS.map((n) => `${scopePrefix(ws)}${n}`), ZOD]);
  for (const pkg of ws.packages) {
    if (pkg.private) continue; // never installed by anyone, so it has no peers to share
    const where = `${pkg.dir}/package.json`;
    const used = new Set<string>();
    for (const field of ["dependencies", "peerDependencies", "optionalDependencies"] as const)
      for (const dep of Object.keys(pkg.json[field] ?? {})) if (tracked.has(dep)) used.add(dep);
    for (const refs of ctx.sources(pkg).imports.values())
      for (const r of refs) {
        const name = r.specifier === ZOD || r.specifier.startsWith(`${ZOD}/`) ? ZOD : undefined;
        const keel = keelNameOf(ws, r.specifier);
        const full = name ?? (keel === undefined ? undefined : `${scopePrefix(ws)}${keel}`);
        if (full !== undefined && tracked.has(full) && full !== pkg.json.name) used.add(full);
      }
    for (const dep of used) {
      ctx.examine("peer-foundation");
      const spec = pkg.json.peerDependencies?.[dep];
      const peerSpec = dep === ZOD ? '"catalog:peers"' : '"workspace:^"';
      const field =
        pkg.json.dependencies?.[dep] !== undefined
          ? "dependencies"
          : pkg.json.optionalDependencies?.[dep] !== undefined
            ? "optionalDependencies"
            : undefined;
      if (field !== undefined) {
        ctx.find(
          "peer-foundation",
          where,
          spec === undefined
            ? `${dep} is in ${field}, but it is a caret peer: move it to peerDependencies as ${peerSpec}`
            : `${dep} is a caret peer, not a dependency: take it out of ${field}`,
        );
        if (spec === undefined) continue;
      }
      if (spec === undefined) {
        ctx.find(
          "peer-foundation",
          where,
          `the sources import ${dep}, which must be a caret peer: add it to peerDependencies as ${peerSpec}`,
        );
        continue;
      }
      const caret =
        dep === ZOD
          ? spec.startsWith("^") ||
            (spec === "catalog:peers" && peersCatalog?.get(ZOD)?.startsWith("^") === true)
          : spec === "workspace:^" || spec.startsWith("^");
      if (!caret)
        ctx.find("peer-foundation", where, `peerDependencies.${dep} is not a caret range`);
    }
  }
}

/** The README sections every package has, in this order. */
export const README_SECTIONS: readonly string[] = [
  "Purpose",
  "Install",
  "API",
  "Seams",
  "Testing",
  "Lessons",
];

/** Each README has the six sections, in order, and none of them is empty. */
export function checkReadmeSections(ctx: Context): void {
  for (const pkg of ctx.ws.packages) {
    ctx.examine("readme-sections");
    const where = `${pkg.dir}/README.md`;
    const abs = join(ctx.ws.root, where);
    if (!existsSync(abs)) {
      ctx.find("readme-sections", where, "the package has no README.md");
      continue;
    }
    const lines = readFileSync(abs, "utf8").split("\n");
    const headings: { name: string; line: number }[] = [];
    let fence = false;
    lines.forEach((line, i) => {
      if (/^\s*(```|~~~)/.test(line)) fence = !fence;
      const m = fence ? null : /^##\s+(.+?)\s*$/.exec(line);
      if (m?.[1] !== undefined) headings.push({ name: m[1], line: i });
    });
    let last = -1;
    for (const section of README_SECTIONS) {
      const at = headings.findIndex((h) => h.name === section);
      if (at === -1) {
        ctx.find("readme-sections", where, `missing the section "## ${section}"`);
        continue;
      }
      if (at < last)
        ctx.find(
          "readme-sections",
          where,
          `"## ${section}" is out of order; the sections run ${README_SECTIONS.join(", ")}`,
        );
      last = Math.max(last, at);
      const start = headings[at]?.line ?? 0;
      const end = headings[at + 1]?.line ?? lines.length;
      // An HTML comment, such as a placeholder, is not content.
      const body = lines
        .slice(start + 1, end)
        .filter((l) => !/^#{1,6}\s/.test(l))
        .join("\n")
        .replace(/<!--[\s\S]*?(?:-->|$)/g, "");
      if (body.trim() === "")
        ctx.find(
          "readme-sections",
          `${where}:${start + 1}`,
          `the section "## ${section}" is empty`,
        );
    }
  }
}

/** The export map with the source condition removed from every entry, nested conditions included. */
export function withoutSourceCondition(value: unknown): unknown {
  if (!isRecord(value)) return value;
  const out: Record<string, unknown> = {};
  for (const [key, inner] of Object.entries(value))
    if (key !== SOURCE_CONDITION) out[key] = withoutSourceCondition(inner);
  return out;
}

/** The value holds the source condition anywhere. */
export function hasSourceCondition(value: unknown): boolean {
  return (
    isRecord(value) &&
    Object.entries(value).some(([k, v]) => k === SOURCE_CONDITION || hasSourceCondition(v))
  );
}

/** publishConfig.exports equals exports without the source condition, subpath for subpath and key order kept. */
export function checkPublishExports(ctx: Context): void {
  for (const pkg of ctx.ws.packages) {
    const exportsMap = pkg.json.exports;
    if (exportsMap === undefined) continue;
    ctx.examine("packed-exports");
    const where = `${pkg.dir}/package.json`;
    const expected = withoutSourceCondition(exportsMap);
    const published = pkg.json.publishConfig?.exports;
    if (published === undefined) {
      if (hasSourceCondition(exportsMap))
        ctx.find(
          "packed-exports",
          where,
          `exports use "${SOURCE_CONDITION}" but publishConfig.exports is missing`,
        );
      continue;
    }
    if (JSON.stringify(published) === JSON.stringify(expected)) continue;
    const want = new Map(exportEntries(expected).map((e) => [e.subpath, JSON.stringify(e.value)]));
    const got = new Map(exportEntries(published).map((e) => [e.subpath, JSON.stringify(e.value)]));
    // Say, for each subpath, which side lacks it or what it should be.
    const fixes: string[] = [];
    for (const subpath of new Set([...want.keys(), ...got.keys()])) {
      const w = want.get(subpath);
      const g = got.get(subpath);
      if (w === g) continue;
      if (g === undefined)
        fixes.push(`${subpath} is missing from publishConfig.exports: add it as ${w}`);
      else if (w === undefined)
        fixes.push(
          `${subpath} is in publishConfig.exports but not in exports: remove it or export it`,
        );
      else fixes.push(`publishConfig.exports["${subpath}"] is ${g}; make it ${w}`);
    }
    if (fixes.length === 0)
      fixes.push(
        `the subpaths are in another order than in exports: list them as ${[...want.keys()].join(", ")}`,
      );
    ctx.find(
      "packed-exports",
      where,
      `${fixes.join("; ")} (publishConfig.exports must equal exports without "${SOURCE_CONDITION}", key order included)`,
    );
  }
}

/** A published package with TypeScript sources ships `dist` and `src`, so its declaration maps resolve. */
export function checkFilesField(ctx: Context): void {
  for (const pkg of ctx.ws.packages) {
    if (pkg.private) continue;
    ctx.examine("files");
    const where = `${pkg.dir}/package.json`;
    const files = pkg.json.files;
    if (files === undefined || files.length === 0) {
      ctx.find("files", where, '"files" is missing; without it the tarball ships everything');
      continue;
    }
    if (ctx.sources(pkg).files.size === 0) continue;
    for (const dir of ["dist", "src"])
      if (!files.some((f) => f.replace(/^\.\//, "").replace(/\/+$/, "") === dir))
        ctx.find(
          "files",
          where,
          `"files" must list ${dir}, so the declaration maps resolve to the shipped source`,
        );
  }
}
