import { createHash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { createFileAtomicSync } from "@keel-kit/file-store";
import manifest from "../package.json" with { type: "json" };
import { checkedPath, type ProjectReport } from "./node.ts";

export const toolVersion: string = manifest.version;

interface Artifact {
  status: "available" | "embedded" | "missing" | "refused" | "unsupported";
  src?: string;
}
export interface Snapshot extends ProjectReport {
  readonly toolVersion: string;
  artifacts?: Record<string, Artifact>;
}

function inspect(root: string, path: string, include: boolean): Artifact {
  try {
    const file = checkedPath(root, path);
    if (!file.ok) return { status: "refused" };
    const stat = lstatSync(file.value, { throwIfNoEntry: false });
    if (!stat) return { status: "missing" };
    if (!stat.isFile()) return { status: "refused" };
    if (!include) return { status: "available" };
    if (!/\.(?:png|jpe?g)$/i.test(path)) return { status: "unsupported" };
    const data = readFileSync(file.value);
    const png = /\.png$/i.test(path);
    const signature = Buffer.from(png ? "89504e470d0a1a0a" : "ffd8ff", "hex");
    if (!data.subarray(0, signature.length).equals(signature)) return { status: "unsupported" };
    return {
      status: "embedded",
      src: "data:image/" + (png ? "png" : "jpeg") + ";base64," + data.toString("base64"),
    };
  } catch {
    return { status: "refused" };
  }
}

/** Only an explicit operator selection authorizes reading local bytes. Never request a URL. */
export function snapshot(
  report: ProjectReport,
  check: boolean,
  embed: string[],
  root: string = ".",
): Snapshot {
  const data: Snapshot = { ...report, toolVersion };
  if (!check && !embed.length) return data;
  const paths = new Set<string>();
  function collect(items?: string[]) {
    for (const path of items ?? []) if (!path.includes(":")) paths.add(path);
  }
  for (const peer of [report, ...Object.values(report.comparisons?.references ?? {})]) {
    for (const row of peer.rows)
      for (const { action } of row.history) if (action.kind === "review") collect(action.evidence);
  }
  for (const row of report.comparisons?.rows ?? [])
    for (const { action } of row.history)
      if (action.kind === "assess")
        for (const observation of [...action.product, ...action.reference])
          collect(observation.evidence);
  const selected = new Set(embed);
  for (const path of selected)
    if (!paths.has(path))
      throw new Error("Select an exact local evidence path from the report: " + path);
  const artifacts = Object.fromEntries(
    [...paths]
      .filter((path) => check || selected.has(path))
      .map((path) => [path, inspect(root, path, selected.has(path))] as const),
  );
  return { ...data, artifacts };
}

// The same built assets and application run on loopback and offline. Only the data source changes.
export function offlineHtml(data: Snapshot, js: string, css: string): string {
  const script = js.replace(/<\/script/gi, "<\\/script").replace(/\r\n?/g, "\n");
  const hash = createHash("sha256").update(script).digest("base64");
  const policy =
    "default-src 'none'; script-src 'sha256-" +
    hash +
    "'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'";
  // Keep the entire report inert even when a label contains a closing script tag.
  const json = JSON.stringify(data).replaceAll("<", "\\u003c");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${policy}">
<meta name="referrer" content="no-referrer">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>UX coverage</title><style>${css}</style></head>
<body><div id="root">Loading UX coverage…</div>
<script id="snapshot" type="application/json">${json}</script>
<script type="module">${script}</script></body></html>`;
}

export function exportReport(data: Snapshot, target: string): void {
  const output = checkedPath(".", target);
  if (!output.ok || !/\.html$/i.test(target))
    throw new Error("Use a new project-relative .html file without symbolic links");
  const index = readFileSync(new URL("./dashboard/index.html", import.meta.url), "utf8");
  function asset(extension: string) {
    const name = index.match(new RegExp('"/(assets/[a-zA-Z0-9._-]+\\.' + extension + ')"'))?.[1];
    if (!name) throw new Error("Dashboard asset missing: " + extension);
    return readFileSync(new URL("./dashboard/" + name, import.meta.url), "utf8");
  }
  const saved = createFileAtomicSync(output.value, offlineHtml(data, asset("js"), asset("css")));
  if (!saved.ok) throw new Error(saved.error.message);
  if (saved.value === "exists") throw new Error("Already exists: " + target);
}
