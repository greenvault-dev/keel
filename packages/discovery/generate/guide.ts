// The index of packages in the files that people and agents read before they install anything. Each one is written
// from the package map, so a package is described in one place.
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { isRecord } from "@keel-kit/toolkit-check";
import type { PackageEntry, Reference } from "../src/types.ts";

const root = resolve(import.meta.dirname, "../../..");
function readRecord(path: string): Record<string, unknown> {
  const value: unknown = JSON.parse(readFileSync(resolve(root, path), "utf8"));
  if (!isRecord(value)) throw new Error("Expected an object in " + path);
  return value;
}
function publisher(): string {
  const { repository } = readRecord("packages/dev-config/keel.json");
  if (typeof repository !== "string") throw new Error("Missing repository in keel.json");
  return repository;
}
const REPOSITORY = publisher();
const SITE = `${REPOSITORY.replace("github.com", "raw.githubusercontent.com")}/main`;

// What an application needs first comes first.
const GROUPS = {
  "app-surface": "Chat, app shell and documents",
  "agent-runtime": "AI agents",
  "ai-and-automation": "Model calls, cost and approvals",
  "app-server": "Sign-in, server and messages",
  "realtime-data": "Live data, storage and jobs",
  "design-foundation": "UI components, themes and motion",
  "interaction-drivers": "Browser and phone automation",
  "toolkit-platform": "Foundations, checks and CI",
} as const;

const home = (p: PackageEntry): string =>
  p.distribution === "native"
    ? p.home
    : `${p.distribution === "tool" ? "tools" : "packages"}/${p.name}`;

function index(reference: Reference, line: (p: PackageEntry) => string, level: string): string {
  const known = new Set<string>(Object.keys(GROUPS));
  const listed = reference.packages.filter((p) => p.use);
  const stray = listed.find((p) => !known.has(p.domain));
  if (stray) throw new Error("No index group for the domain of " + stray.name);
  return Object.entries(GROUPS)
    .map(([domain, title]) => {
      const rows = listed.filter((p) => p.domain === domain).map(line);
      return `${level} ${title}\n\n${rows.join("\n")}`;
    })
    .join("\n\n");
}

const START = "<!-- index:start, written by `pnpm --filter @keel-kit/discovery write:guide` -->";
const END = "<!-- index:end -->";
function between(path: string, content: string): string {
  const text = readFileSync(resolve(root, path), "utf8");
  const start = text.indexOf(START),
    end = text.indexOf(END);
  if (start < 0 || end < start) throw new Error("Missing index markers in " + path);
  return `${text.slice(0, start + START.length)}\n\n${content}\n\n${text.slice(end)}`;
}

function llms(reference: Reference): string {
  const list = index(
    reference,
    (p) =>
      `- [${p.distribution === "package" ? p.packageName : home(p)}](${SITE}/${home(p)}/README.md): ${p.use}`,
    "##",
  );
  return `# Keel

> MIT-licensed TypeScript packages for web and phone apps with AI in them, under the npm scope @keel-kit. Use one package or many. Each has one job and its own version.

Find the line that matches the task, read that README, then install only that package. Keel has nothing for what is missing here, such as payments, calendars or maps.

- [Repository](${REPOSITORY})
- [Install and use](${SITE}/README.md)
- [Rules and layers](${SITE}/docs/ARCHITECTURE.md)
- [Package map as data](${SITE}/keel-map.json)

${list}
`;
}

function components(reference: Reference): string {
  const rows = reference.components.map((c) => {
    const also = reference.componentWords[c.id];
    return `- \`${c.component}\`: ${c.summary}${also ? ` Also called ${also.join(", ")}.` : ""}`;
  });
  const modules = reference.catalogue.content.map((c) => `- \`${c.id}\`: ${c.summary}`);
  return `${rows.join("\n")}\n\nLarger parts that a renderer loads on demand:\n\n${modules.join("\n")}`;
}

const keywords = (p: PackageEntry): string[] => [
  ...new Set(["keel", ...p.words.map((word) => word.toLowerCase().replaceAll(" ", "-"))]),
];

/** Every file that carries the index, with the content it should have. */
export function guide(reference: Reference): ReadonlyMap<string, string> {
  const files = new Map<string, string>([
    ["llms.txt", llms(reference)],
    [
      "README.md",
      between(
        "README.md",
        index(reference, (p) => `- [${p.name}](${home(p)}/README.md): ${p.use}`, "###"),
      ),
    ],
    [
      "plugins/keel/skills/use/SKILL.md",
      between(
        "plugins/keel/skills/use/SKILL.md",
        index(
          reference,
          (p) => `- \`${p.distribution === "package" ? p.name : home(p)}\`: ${p.use}`,
          "###",
        ),
      ),
    ],
    [
      "plugins/keel/skills/ui/SKILL.md",
      between("plugins/keel/skills/ui/SKILL.md", components(reference)),
    ],
  ]);
  for (const p of reference.packages) {
    if (p.distribution !== "package") continue;
    const path = `${home(p)}/package.json`;
    const { name, version, description, keywords: _, ...rest } = readRecord(path);
    const manifest = { name, version, description, keywords: keywords(p), ...rest };
    files.set(path, JSON.stringify(manifest, null, 2) + "\n");
  }
  return files;
}

/** Compares by words, because the formatter owns the line breaks. */
const same = (path: string, a: string, b: string): boolean =>
  path.endsWith(".json")
    ? JSON.stringify(JSON.parse(a)) === JSON.stringify(JSON.parse(b))
    : a === b;

export function writeGuide(reference: Reference, check: boolean): void {
  const stale: string[] = [];
  for (const [path, content] of guide(reference)) {
    const file = resolve(root, path);
    if (same(path, readFileSync(file, "utf8"), content)) continue;
    stale.push(path);
    if (!check) writeFileSync(file, content);
  }
  if (check && stale.length)
    throw new Error(
      `The package index drifted in ${stale.join(", ")}. Run pnpm --filter @keel-kit/discovery write:guide.`,
    );
}
