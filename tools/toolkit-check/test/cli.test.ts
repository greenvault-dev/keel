import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  defaultBase,
  EXIT,
  main,
  type PackPackages,
  packWithPnpm,
  parseCliArgs,
} from "../src/cli.ts";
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

/** A pack that fails the way pnpm reports it. */
const failedPack: PackPackages = () => "pnpm pack exited with 1:\nERR_PNPM_SOMETHING the reason";

/** Gives the result package a dependency the catalog does not hold, which pnpm refuses to pack. */
function unknownCatalogEntry(root: string): void {
  const manifest = join(root, "packages/result/package.json");
  const json: unknown = JSON.parse(readFileSync(manifest, "utf8"));
  writeFileSync(
    manifest,
    JSON.stringify({ ...Object(json), dependencies: { "change-case": "catalog:" } }),
  );
}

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
    expect(parseCliArgs(["--check", "everything"])).toEqual({
      error: expect.stringMatching(
        /^unknown check everything; the checks are manifest, layering, /,
      ),
    });
    expect(parseCliArgs(["--registry", "not-a-url"])).toEqual({
      error: "--registry needs an http or https URL, got not-a-url",
    });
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

  it("a failed pack is shown with pnpm's words, and the checks that need no tarball still report", async () => {
    const root = fixtureWorkspace();
    unknownCatalogEntry(root);
    // Built: the dist folders exist, so the pack failure is not blamed on a missing build.
    for (const name of ["base", "checker", "result"])
      mkdirSync(join(root, "packages", name, "dist"), { recursive: true });
    const { err } = capture();
    const argv = ["--root", root, "--base", "HEAD", "--check", "catalog-only", "--check", "files"];
    expect(await main(argv, { fetch: unusedFetch, pack: failedPack })).toBe(EXIT.notJudged);
    const text = err.join("\n");
    expect(text).toContain(
      "packages/result/package.json: catalog-only: change-case is missing from the default catalog",
    );
    expect(text).toContain("ERR_PNPM_SOMETHING the reason");
    expect(text).toMatch(/not judged: packing failed, so files could not read the tarballs/);
    expect(text).not.toContain("run the build first");
  });

  it("blames a failed pack on the build only when a dist folder is missing", async () => {
    const root = fixtureWorkspace();
    const { err } = capture();
    const argv = ["--root", root, "--base", "HEAD", "--check", "files"];
    expect(await main(argv, { fetch: unusedFetch, pack: failedPack })).toBe(EXIT.notJudged);
    expect(err.join("\n")).toContain(
      "@fixture/base, @fixture/checker, @fixture/result have no dist folder: run the build first (pnpm build)",
    );
  });

  it("packs nothing when no selected check reads a tarball", async () => {
    const root = fixtureWorkspace();
    unknownCatalogEntry(root);
    capture();
    const argv = ["--root", root, "--base", "HEAD", "--check", "catalog-only"];
    const pack = vi.fn<PackPackages>(() => undefined);
    expect(await main(argv, { fetch: unusedFetch, pack })).toBe(EXIT.findings);
    expect(pack).not.toHaveBeenCalled();
  });

  it("packWithPnpm returns pnpm's own error", () => {
    // The smallest workspace pnpm refuses to pack: one package and no root manifest, so pnpm resolves no runtime
    // and stops at the catalog entry it cannot find.
    const root = scratch("ws");
    writeFileSync(join(root, "pnpm-workspace.yaml"), "packages:\n  - packages/*\n");
    mkdirSync(join(root, "packages/result"), { recursive: true });
    writeFileSync(
      join(root, "packages/result/package.json"),
      '{ "name": "@fixture/result", "version": "0.0.0" }',
    );
    unknownCatalogEntry(root);
    const failed = packWithPnpm(root, ["@fixture/result"], scratch("out"));
    expect(failed).toMatch(/^pnpm pack exited with 1:\n/);
    expect(failed).toContain("ERR_PNPM_CATALOG_ENTRY_NOT_FOUND_FOR_SPEC");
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
    expect(defaultBase(root)).toEqual({
      ref: expect.stringMatching(/^[0-9a-f]{40}$/),
      source: "the merge base with main",
    });
    expect(defaultBase(scratch("bare"))).toEqual({
      ref: "HEAD^1",
      source: "no origin/main or main resolves",
    });
  });
});
