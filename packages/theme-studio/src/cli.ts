#!/usr/bin/env node
import { mkdir, readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isPlainName } from "@keel-kit/base";
import { createFileAtomicSync, writeFileAtomicSync } from "@keel-kit/file-store";
import { defineTheme, parseTheme, resolveChartLines, resolveTheme } from "@keel-kit/theme";
import { colourTheme, PRESET_IDS, themePreset } from "@keel-kit/theme/authoring";
import { nativeThemeFile } from "@keel-kit/theme/native";
import {
  ACCENTS,
  CHART_SCHEMES,
  contrastReport,
  GROUNDS,
  MODES,
  parsePaletteSeed,
} from "@keel-kit/tokens";
import { FORMS } from "@keel-kit/ui-contracts";
import manifest from "../package.json" with { type: "json" };
import { fileStore, scaffoldTheme } from "./node.ts";

const [command, ...args] = process.argv.slice(2);
function option(flag: string) {
  const index = args.indexOf(flag);
  if (index < 0) return undefined;
  const value = args[index + 1];
  if (!value || value.startsWith("--")) throw new Error("Missing value for " + flag);
  args.splice(index, 2);
  return value;
}
async function checkFiles(files: readonly string[]) {
  if (!files.length) throw new Error("Choose one or more theme files");
  for (const file of files) {
    let source: unknown;
    try {
      source = JSON.parse(await readFile(file, "utf8"));
    } catch (error) {
      console.log(
        JSON.stringify({
          file,
          ok: false,
          error: error instanceof SyntaxError ? "Invalid JSON" : "Cannot read file",
        }),
      );
      process.exitCode = 1;
      continue;
    }
    const result = parseTheme(source, "strict");
    if (!result.ok) {
      console.log(JSON.stringify({ file, ok: false, error: result.error }));
      process.exitCode = 1;
      continue;
    }
    const { theme } = result.value;
    const checks = MODES.flatMap((mode) =>
      FORMS.map((form) => {
        const resolved = resolveTheme(theme, mode, form);
        const { tokens } = resolved;
        const weakest = contrastReport(tokens).reduce((a, b) =>
          a.ratio / a.floor.min < b.ratio / b.floor.min ? a : b,
        );
        return {
          mode,
          form,
          closestToFloor: weakest,
          chart: resolveChartLines(resolved),
          series: tokens.series,
        };
      }),
    );
    console.log(JSON.stringify({ file, ok: true, id: theme.id, version: theme.version, checks }));
  }
}

async function openStudio() {
  const registry = option("--registry");
  const port = Number(option("--port") ?? 0);
  const stores = new Map<string, ReturnType<typeof fileStore>>();
  for (const path of args) {
    const id = basename(path, ".json"),
      store = fileStore(dirname(resolve(path)));
    if (!isPlainName(id) || !path.endsWith(".json") || stores.has(id) || !(await store.load(id)))
      throw new Error("Choose readable <id>.json files with unique ids");
    stores.set(id, store);
  }
  if (!stores.size) throw new Error("Choose at least one theme");
  const { build } = await import("vite");
  const root = fileURLToPath(new URL(".", import.meta.url));
  const bundle = await build({
    configFile: false,
    envFile: false,
    publicDir: false,
    root,
    logLevel: "error",
    plugins: [
      {
        name: "studio-registry",
        enforce: "pre",
        resolveId(source, importer) {
          return registry && importer === resolve(root, "host.js") && source === "./registry.js"
            ? resolve(registry)
            : null;
        },
      },
    ],
    build: {
      write: false,
      cssCodeSplit: false,
      rollupOptions: { input: resolve(root, "host.js") },
    },
  });
  const assets = new Map<string, string | Uint8Array>();
  let head = "";
  for (const output of Array.isArray(bundle) ? bundle : [bundle]) {
    if (!("output" in output)) continue;
    for (const file of output.output) {
      assets.set("/" + file.fileName, file.type === "chunk" ? file.code : file.source);
      if (file.type === "chunk" && file.isEntry)
        head += '<script type="module" src="/' + file.fileName + '"></script>';
      if (file.fileName.endsWith(".css"))
        head += '<link rel="stylesheet" href="/' + file.fileName + '">';
    }
  }
  assets.set(
    "/",
    '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Theme studio</title><style>body{margin:0}</style>' +
      head +
      '<main id="studio"></main></html>',
  );
  let host = "";
  async function serve(req: IncomingMessage, res: ServerResponse) {
    const url = req.url ?? "";
    res.setHeader("Cache-Control", "no-store");
    if (req.headers.host !== host) {
      res.writeHead(403).end();
      return;
    }
    const asset = assets.get(url);
    if (asset && req.method === "GET") {
      res.setHeader(
        "Content-Type",
        url === "/" ? "text/html" : url.endsWith(".css") ? "text/css" : "text/javascript",
      );
      res.end(asset);
      return;
    }
    if (
      url !== "/store" ||
      req.method !== "POST" ||
      req.headers.origin !== "http://" + host ||
      req.headers["content-type"] !== "application/json"
    ) {
      res.writeHead(403).end();
      return;
    }
    req.setEncoding("utf8");
    let raw = "";
    for await (const part of req) {
      raw += part;
      if (raw.length > 1048576) {
        res.writeHead(413).end();
        return;
      }
    }
    const { op, args: a } = JSON.parse(raw);
    const id = op === "save" ? a.doc.id : a.id,
      store = stores.get(id);
    res.setHeader("Content-Type", "application/json");
    if (op === "list") {
      const rows = await Promise.all(
        [...stores].map(async ([key, s]) => ({
          id: key,
          label: (await s.load(key))?.doc.label ?? key,
        })),
      );
      res.end(JSON.stringify(rows));
      return;
    }
    if (!store) {
      res.writeHead(404).end();
      return;
    }
    if (op === "load") res.end(JSON.stringify(await store.load(id)));
    else if (op === "history") res.end(JSON.stringify(await store.history?.(id)));
    else if (op === "save") res.end(JSON.stringify(await store.save(a.doc, a.note)));
    else res.writeHead(400).end();
  }
  const server = createServer((req, res) => {
    void serve(req, res).catch(() => res.writeHead(400).end());
  });
  server.listen(port, "127.0.0.1", () => {
    const address = server.address();
    if (address && typeof address !== "string") {
      host = address.address + ":" + address.port;
      console.log("Theme studio http://" + host + "/");
    }
  });
}
const presets = [...PRESET_IDS, "rounded", "ledger"] as const;
const usage = [
  "keel-studio new <id> --out <id>.json [--from " + presets.join("|") + "]",
  "keel-studio generate <id> --seed '#rrggbb' --out <id>.json [--from " + presets.join("|") + "]",
  "  [--accent " +
    ACCENTS.join("|") +
    "] [--ground " +
    GROUNDS.join("|") +
    "] [--chart " +
    CHART_SCHEMES.join("|") +
    "]",
  "keel-studio --version              Print the installed Theme Studio version",
  "keel-studio check <theme.json>...   Print one JSON result per file",
  "keel-studio native <theme.json> --out <file>.json [--form " + FORMS.join("|") + "]",
  "keel-studio open <theme.json>... [--port number] [--registry module]",
].join("\n");
function choice<T extends string>(flag: string, values: readonly T[], fallback: T): T {
  const value = option(flag) ?? fallback;
  const pick = values.find((v) => v === value);
  if (!pick) throw new Error("Choose " + flag + " from " + values.join(", "));
  return pick;
}
async function create(generate: boolean) {
  const preset = choice("--from", presets, generate ? "sea-glass" : "rounded");
  const out = option("--out");
  const options = generate
    ? {
        seed: parsePaletteSeed(option("--seed") ?? ""),
        accent: choice("--accent", ACCENTS, "original"),
        ground: choice("--ground", GROUNDS, "tinted"),
        chart: choice("--chart", CHART_SCHEMES, "split"),
      }
    : undefined;
  const id = args[0];
  if (!id || args.length !== 1 || !isPlainName(id) || !out || basename(out) !== id + ".json")
    throw new Error("Choose a plain id and matching <id>.json output.\n" + usage);
  const base =
    preset === "rounded" || preset === "ledger"
      ? scaffoldTheme(id, preset)
      : { ...themePreset(preset), id, label: id };
  let doc = base;
  if (options) {
    const { seed, accent, ground, chart } = options;
    if (!seed) throw new Error("Choose --seed '#rrggbb'");
    doc = colourTheme(base, { seed, accent, ground }, chart);
  }
  const validated = defineTheme(doc);
  await mkdir(dirname(out), { recursive: true });
  const created = createFileAtomicSync(out, JSON.stringify(validated, null, 2) + "\n");
  if (!created.ok) throw new Error(created.error.message);
  if (created.value === "exists") throw new Error("Theme already exists");
}
async function writeNative() {
  const form = choice("--form", FORMS, "phone");
  const out = option("--out");
  const [file] = args;
  if (!file || args.length !== 1 || !out || resolve(out) === resolve(file))
    throw new Error("Choose one theme file and another file for --out.\n" + usage);
  const result = parseTheme(JSON.parse(await readFile(file, "utf8")), "strict");
  if (!result.ok) throw new Error(result.error.message);
  const text = JSON.stringify(nativeThemeFile(result.value.theme, form), null, 2) + "\n";
  const written = writeFileAtomicSync(out, text);
  if (!written.ok) throw new Error(written.error.message);
}
try {
  switch (command) {
    case "new":
    case "generate":
      await create(command === "generate");
      break;
    case "native":
      await writeNative();
      break;
    case "open":
      await openStudio();
      break;
    case "check":
      await checkFiles(args);
      break;
    case "--version":
      if (args.length) throw new Error(usage);
      console.log(manifest.version);
      break;
    case "--help":
    case "-h":
      console.log(usage);
      break;
    default:
      throw new Error(usage);
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : "Theme command failed");
  process.exitCode = 1;
}
