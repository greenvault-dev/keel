import { BUILD_META_NAME } from "@keel-kit/lifecycle/build";
import type { Plugin } from "vite";
import type { CachePlan, WebManifestInput } from "./index.ts";
import type { WorkerPlan } from "./worker.ts";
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
        plan,
      };
      return (
        'import {installWorker} from "@keel-kit/installable/worker";installWorker(' +
        JSON.stringify(config) +
        ")"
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
