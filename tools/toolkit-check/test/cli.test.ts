import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { defaultBase, EXIT, main, parseCliArgs } from "../src/cli.ts";
import type { RegistryFetch } from "../src/registry.ts";
import { cleanUp, fixtureWorkspace, packWorkspace, scratch } from "./workspaces.ts";

afterEach(() => {
  vi.restoreAllMocks();
  cleanUp();
});

/** api-diff is left out of these runs, so the registry is never read. */
const unusedFetch: RegistryFetch = () => Promise.reject(new Error("the registry is not read here"));
const offline = (root: string, packed: string): string[] => [
  "--root",
  root,
  "--packed-dir",
  packed,
  "--base",
  "HEAD",
  ...["manifest", "layering", "platform", "packed-exports", "files", "changeset-present"].flatMap(
    (c) => ["--check", c],
  ),
];

function capture(): { out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  vi.spyOn(console, "log").mockImplementation((line: string) => {
    out.push(line);
  });
  vi.spyOn(console, "error").mockImplementation((line: string) => {
    err.push(line);
  });
  return { out, err };
}

describe("pnpm check:toolkit", () => {
  it("prints its usage and exits 0 on --help", async () => {
    const { out } = capture();
    expect(await main(["--help"], { fetch: unusedFetch })).toBe(EXIT.clean);
    expect(out.join("\n")).toContain("usage: pnpm check:toolkit");
  });

  it("refuses an unknown argument or check with exit 2", async () => {
    const { err } = capture();
    expect(await main(["--nope"], { fetch: unusedFetch })).toBe(EXIT.notJudged);
    expect(err.join("\n")).toContain("unknown argument --nope");
    expect(parseCliArgs(["--check", "everything"])).toEqual({ error: "unknown check everything" });
    expect(parseCliArgs(["--", "--base", "HEAD"])).toEqual({
      root: ".",
      base: "HEAD",
      registry: "https://registry.npmjs.org",
    });
  });

  it("exits 0 on a clean workspace and 1 with findings", async () => {
    const root = fixtureWorkspace();
    const packed = packWorkspace(root);
    const { err } = capture();
    expect(await main(offline(root, packed), { fetch: unusedFetch })).toBe(EXIT.clean);
    writeFileSync(join(root, "packages/result/src/index.ts"), 'import "node:fs";\n');
    expect(await main(offline(root, packed), { fetch: unusedFetch })).toBe(EXIT.findings);
    expect(err.join("\n")).toMatch(/packages\/result\/src\/index\.ts:1: platform: /);
  });

  it("exits 2 when the workspace cannot be judged", async () => {
    const { err } = capture();
    expect(await main(offline(scratch("bare"), scratch("p")), { fetch: unusedFetch })).toBe(
      EXIT.notJudged,
    );
    expect(err.join("\n")).toContain("not judged");
  });

  it("measures from HEAD^1 when no main branch resolves", () => {
    const root = fixtureWorkspace();
    expect(defaultBase(root)).toMatch(/^[0-9a-f]{40}$/);
    expect(defaultBase(scratch("bare"))).toBe("HEAD^1");
  });
});
