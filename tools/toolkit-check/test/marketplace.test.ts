import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "vitest";
import { z } from "zod";
import { frontMatter } from "../src/checks/changesets.ts";

const root = resolve(import.meta.dirname, "../../..");
const read = (file: string): string => readFileSync(resolve(root, file), "utf8");

function toolkitPlugin() {
  const marketplace = z.object({
    name: z.literal("keel"),
    plugins: z.array(z.object({ name: z.string(), source: z.string(), version: z.string() })),
  });
  const listing = marketplace.parse(JSON.parse(read(".claude-plugin/marketplace.json")));
  const plugin = listing.plugins.find((item) => item.name === listing.name);
  if (!plugin) throw new Error("Missing toolkit plugin");
  return plugin;
}

it("both clients install the version advertised by the toolkit marketplace", () => {
  const plugin = toolkitPlugin();
  const identity = z.object({ name: z.literal("keel"), version: z.string().min(1) });
  const expected = identity.parse(plugin);
  for (const client of ["claude", "codex"]) {
    const path = `${plugin.source}/.${client}-plugin/plugin.json`;
    expect(identity.parse(JSON.parse(read(path))), path).toEqual(expected);
  }
  expect(read(`${plugin.source}/skills/use/SKILL.md`)).toMatch(/^name: use$/m);
});

it("skills have no independent version counters", () => {
  const skills = resolve(root, toolkitPlugin().source, "skills");
  for (const dir of readdirSync(skills, { withFileTypes: true })) {
    if (!dir.isDirectory()) continue;
    const header = frontMatter(read(resolve(skills, dir.name, "SKILL.md")));
    expect(header, dir.name).toHaveProperty("name", dir.name);
    expect(header, dir.name).not.toHaveProperty("version");
    expect(header, dir.name).not.toHaveProperty("metadata.version");
  }
});
