// Proof that the leak layer runs with plain node and nothing else: its import graph holds only node: built-ins and
// its own files, and a copy of its folder alone runs a real scan. Synthetic, invented terms only.
import { execFileSync, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const LAYER = fileURLToPath(new URL("../src/leak-scan/", import.meta.url));
const ENTRY = "main.ts";

// import ... from "x", export ... from "x", import "x" and import("x").
const SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(?\s*)["']([^"']+)["']/g;

function specifiers(file: string): string[] {
  return [...readFileSync(file, "utf8").matchAll(SPECIFIER)].map((m) => m[1] ?? "");
}

let scratch: string[] = [];
afterEach(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
  scratch = [];
});
const tempDir = (prefix: string): string => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  scratch.push(dir);
  return dir;
};

describe("the dependency-free leak layer", () => {
  it("imports only node: built-ins and relative files inside its own folder", () => {
    const seen = new Set<string>();
    const outside: string[] = [];
    const visit = (file: string): void => {
      if (seen.has(file)) return;
      seen.add(file);
      for (const spec of specifiers(file)) {
        if (spec.startsWith("node:")) continue;
        const target = resolve(dirname(file), spec);
        const inside = spec.startsWith("./") && !relative(LAYER, target).startsWith("..");
        if (!inside || !spec.endsWith(".ts") || !existsSync(target)) {
          outside.push(`${relative(LAYER, file)} -> ${spec}`);
          continue;
        }
        visit(target);
      }
    };
    visit(join(LAYER, ENTRY));
    expect(outside).toEqual([]);
    // Every file of the folder is reached from the entry, so the folder is exactly what the entry needs.
    const files = readdirSync(LAYER).filter((name) => name.endsWith(".ts"));
    expect([...seen].map((file) => relative(LAYER, file)).toSorted()).toEqual(files.toSorted());
  });

  it("runs from a copy of its folder alone: help, and a real scan of a fixture repository", () => {
    const alone = tempDir("leak-layer-");
    cpSync(LAYER, alone, { recursive: true });
    const entry = join(alone, ENTRY);
    const env: Record<string, string | undefined> = { ...process.env };
    for (const key of ["KEEL_LEAK_TERMS", "GITHUB_EVENT_NAME", "GITHUB_EVENT_PATH", "NODE_OPTIONS"])
      delete env[key];

    const help = spawnSync(process.execPath, [entry, "--help"], { env, encoding: "utf8" });
    expect(help.status, help.stderr).toBe(0);
    expect(help.stdout).toContain("--since-remotes <commit>");

    const repo = tempDir("leak-layer-repo-");
    const git = (...args: string[]): string =>
      execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" });
    git("init", "-q", "-b", "main");
    git("config", "user.email", "t@example.com");
    git("config", "user.name", "t");
    git("config", "commit.gpgsign", "false");
    writeFileSync(join(repo, "a.md"), "fine\nthe zorblax helper\n");
    writeFileSync(join(repo, "b.md"), "fine\n");
    git("add", "-A");
    git("commit", "-qm", "Initial");
    const terms = Buffer.from(["keel-leak-terms/1", "b quuxcorp", "v zorblax", "end 2"].join("\n"));
    const scan = spawnSync(
      process.execPath,
      [entry, "--root", repo, "--min-terms", "2", "--min-files", "2", "--rev", "HEAD"],
      { env: { ...env, KEEL_LEAK_TERMS: terms.toString("base64") }, encoding: "utf8" },
    );
    expect(scan.status, scan.stderr).toBe(1);
    expect(scan.stdout.trimEnd().split("\n")).toEqual([
      "a.md:2 vocabulary",
      "leak-scan: 1 finding(s); text not shown; 2 files; rules: generic and terms",
    ]);
  });
});
