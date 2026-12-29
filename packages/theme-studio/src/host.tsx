// oxlint-disable-next-line import/no-unassigned-import -- renderer styles
import "@keel-kit/ui-web/styles.css";
import { CopyProvider } from "@keel-kit/copy/react";
import { uiCopy } from "@keel-kit/ui-contracts";
import { createRoot } from "react-dom/client";
import { type ThemeStore, ThemeStudio } from "./index.tsx";
import SAMPLE_REGISTRY from "./registry.js";

async function call<T>(op: string, args: unknown): Promise<T> {
  const response = await fetch("/store", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ op, args }),
  });
  if (!response.ok) throw new Error("Store request failed");
  return response.json();
}
const store: ThemeStore = {
  list: () => call("list", {}),
  load: (id) => call("load", { id }),
  save: (doc, note) => call("save", { doc, note }),
  history: (id) => call("history", { id }),
};
const root = document.getElementById("studio");
if (root)
  createRoot(root).render(
    <CopyProvider namespaces={[uiCopy]} defaultLocale="en">
      <ThemeStudio registry={SAMPLE_REGISTRY} store={store} />
    </CopyProvider>,
  );
