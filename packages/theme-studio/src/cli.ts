#!/usr/bin/env node
import { mkdir } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isPlainName } from "@keel-kit/base";
import { createFileAtomicSync } from "@keel-kit/file-store";
import { defineTheme } from "@keel-kit/theme";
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
    '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Theme studio</title>' +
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
if (command === "new") {
  const preset = option("--from") ?? "rounded",
    out = option("--out"),
    id = args[0];
  if (
    !id ||
    args.length !== 1 ||
    !isPlainName(id) ||
    !out ||
    basename(out) !== id + ".json" ||
    (preset !== "rounded" && preset !== "ledger")
  )
    throw new Error("Use new <id> --from rounded|ledger --out themes/<id>.json");
  await mkdir(dirname(out), { recursive: true });
  const created = createFileAtomicSync(
    out,
    JSON.stringify(defineTheme(scaffoldTheme(id, preset)), null, 2) + "\n",
  );
  if (!created.ok) throw new Error(created.error.message);
  if (created.value === "exists") throw new Error("Theme already exists");
} else if (command === "open") await openStudio();
else
  throw new Error(
    "Use new <id> --out themes/<id>.json or open themes/*.json [--port number] [--registry module]",
  );
