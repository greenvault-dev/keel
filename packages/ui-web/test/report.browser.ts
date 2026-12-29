import { CopyProvider } from "@keel-kit/copy/react";
import { uiCopy } from "@keel-kit/ui-contracts";
import { SAMPLE_REGISTRY as registry } from "@keel-kit/ui-contracts/specimens";
import { memoryPreferenceStore } from "@keel-kit/ui-contracts/testing/preference-store";
import { createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { commands } from "vitest/browser";
import { createUi } from "../src/index.ts";
import { ReportPreview } from "../src/preview.ts";
import { harnessThemes as themes } from "../src/testing/harness.ts";

declare module "vitest/browser" {
  interface BrowserCommands {
    previewRequests(path: string): Promise<number>;
  }
}

it("keeps hostile preview text inert and reports a frame error only once", async () => {
  const node = document.createElement("div");
  document.body.append(node);
  const root = createRoot(node);
  const path = "/preview-request-probe.png";
  const hostile = '</title><img src="' + path + '"><style>@import "' + path + '";</style>';
  const onError = vi.fn();
  const loaded = vi.fn();
  node.addEventListener("load", loaded, true);
  try {
    root.render(
      h(CopyProvider, {
        defaultLocale: "en",
        namespaces: [],
        children: h(ReportPreview, {
          title: { data: hostile },
          sections: [
            { kind: "paragraph", text: "<img src=x>" },
            { kind: "table", rows: [["Notes"], [hostile]] },
          ],
          onError,
        }),
      }),
    );
    await vi.waitFor(() => expect(loaded).toHaveBeenCalled());
    const frame = node.querySelector("iframe");
    expect(frame?.getAttribute("sandbox")).toBe("");
    expect(frame?.srcdoc).toContain("default-src 'none'");
    expect(frame?.srcdoc).toContain("&lt;img src=x&gt;");
    expect(frame?.srcdoc).not.toContain("<img");
    expect(await commands.previewRequests(path)).toBe(0);
    frame?.dispatchEvent(new Event("error", { bubbles: true }));
    expect(onError).toHaveBeenCalledTimes(1);
  } finally {
    root.unmount();
    node.remove();
  }
});

it("withholds external frames by default and passes the active tokens to isolated text", async () => {
  const ui = createUi(registry);
  const node = document.createElement("div");
  document.body.append(node);
  const root = createRoot(node);
  const title = { data: "Output" };
  const path = "/document-with-resources.html";
  try {
    root.render(
      h(CopyProvider, {
        defaultLocale: "en",
        namespaces: [uiCopy],
        children: h(ui.UiProvider, {
          themes,
          form: "desktop",
          preferences: memoryPreferenceStore(),
          children: [
            h(ui.DocumentFrame, { key: "url", title, src: path }),
            h(ReportPreview, { key: "text", title, sections: [], onError: vi.fn() }),
          ],
        }),
      }),
    );
    await vi.waitFor(() =>
      expect(node.querySelector(".ui-document-frame")?.getAttribute("data-state")).toBe("error"),
    );
    expect(node.querySelectorAll("iframe")).toHaveLength(1);
    const html = node.querySelector("iframe")?.srcdoc;
    expect(html).toMatch(/color-scheme:(light|dark);/);
    expect(html).toContain("--ui-font-text:");
    expect(await commands.previewRequests(path)).toBe(0);
  } finally {
    root.unmount();
    node.remove();
  }
});
