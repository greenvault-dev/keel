import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../src");

/** Every module specifier a file imports or re-exports, type-only ones included. */
function specifiers(file: string): string[] {
  const text = readFileSync(file, "utf8");
  const found: string[] = [];
  for (const match of text.matchAll(/^\s*(?:import|export)\b[^"';]*?from\s*["']([^"']+)["']/gms))
    if (match[1] !== undefined) found.push(match[1]);
  for (const match of text.matchAll(/^\s*import\s*["']([^"']+)["']/gm))
    if (match[1] !== undefined) found.push(match[1]);
  return found;
}

/** The files reachable from `entry` through relative imports, each with what it imports. */
function importGraph(entry: string): Map<string, string[]> {
  const graph = new Map<string, string[]>();
  const queue = [entry];
  for (let file = queue.pop(); file !== undefined; file = queue.pop()) {
    if (graph.has(file)) continue;
    const imports = specifiers(file);
    graph.set(file, imports);
    for (const spec of imports) if (spec.startsWith(".")) queue.push(resolve(dirname(file), spec));
  }
  return graph;
}

const isZod = (spec: string): boolean => spec === "zod" || spec.startsWith("zod/");

describe("the root entry", () => {
  it("reaches no zod import from src/index.ts", () => {
    const graph = importGraph(resolve(SRC, "index.ts"));
    // The walk sees the whole root: resolution, contrast and the projections among it.
    expect(graph.has(resolve(SRC, "resolve.ts"))).toBe(true);
    expect(graph.has(resolve(SRC, "project.ts"))).toBe(true);
    expect(graph.has(resolve(SRC, "schema.ts"))).toBe(false);
    const zod = [...graph].flatMap(([file, imports]) =>
      imports.filter(isZod).map((spec) => `${file.slice(SRC.length + 1)} imports ${spec}`),
    );
    expect(zod).toEqual([]);
  });

  it("would catch zod where the schema imports it", () => {
    const graph = importGraph(resolve(SRC, "schema.ts"));
    expect(graph.get(resolve(SRC, "schema.ts"))?.some(isZod)).toBe(true);
  });
});
