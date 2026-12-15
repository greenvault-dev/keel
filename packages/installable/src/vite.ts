import { BUILD_META_NAME } from "@keel-kit/lifecycle/build";
import type { Plugin } from "vite";
import type { CachePlan, WebManifestInput, WorkerPlan } from "./index.ts";
export interface PluginOptions {
  manifest: WebManifestInput;
  plan: CachePlan;
  worker?: Omit<WorkerPlan, "plan">;
}
/** Emits a module service worker alongside the app entry, with the same build identity. */
export function installablePlugin({ manifest: m, plan, worker }: PluginOptions): Plugin {
  const entry = "virtual:installable-worker";
  return {
    name: "keel-installable",
    apply: "build",
    buildStart() {
      this.emitFile({
        type: "asset",
        fileName: "manifest.webmanifest",
        source: JSON.stringify({
          name: m.name,
          short_name: m.shortName,
          start_url: m.startUrl,
          display: "standalone",
          theme_color: m.themeColor,
          background_color: m.backgroundColor,
          icons: m.icons,
        }),
      });
      this.emitFile({ type: "chunk", id: entry, fileName: "sw.js" });
    },
    resolveId(id) {
      return id === entry ? "\0" + entry : null;
    },
    load(id) {
      if (id !== "\0" + entry) return null;
      const config: WorkerPlan = {
        cachePrefix: "app-",
        fallback: { title: m.name, body: "", url: "/", kind: "notification" },
        actionIds: [],
        ...worker,
        plan: { ...plan, precache: ["__KEEL_PRECACHE_PATHS__"] },
      };
      return (
        'import {installWorker} from "@keel-kit/installable/worker";installWorker(' +
        JSON.stringify(config) +
        ")"
      );
    },
    // Only the final bundle knows the hashed asset paths. The worker has a fixed name.
    generateBundle(_, bundle) {
      const sw = bundle["sw.js"];
      if (!sw || sw.type !== "chunk") this.error("Missing installable worker");
      const files = new Set(plan.precache);
      if (plan.fallback) {
        files.add(plan.fallback);
        for (const file of Object.keys(bundle)) {
          if (
            file !== "sw.js" &&
            !file.endsWith(".map") &&
            (file === "manifest.webmanifest" ||
              /\.(?:m?js|css|woff2?|ttf|svg|png|jpe?g|avif|webp|wasm)$/i.test(file))
          )
            files.add("/" + file);
        }
      }
      const marker = /["'`]__KEEL_PRECACHE_PATHS__["'`]/;
      if (!marker.test(sw.code)) this.error("Missing worker precache list");
      sw.code = sw.code.replace(marker, () =>
        Array.from(files, (path) => JSON.stringify(path)).join(","),
      );
    },
    transformIndexHtml() {
      return [
        {
          tag: "link",
          attrs: { rel: "manifest", href: "/manifest.webmanifest" },
          injectTo: "head",
        },
        { tag: "meta", attrs: { name: BUILD_META_NAME, content: plan.build }, injectTo: "head" },
        { tag: "meta", attrs: { name: "theme-color", content: m.themeColor }, injectTo: "head" },
      ];
    },
  };
}
