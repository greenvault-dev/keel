import { CopyProvider } from "@keel-kit/copy/react";
import { createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { commands } from "vitest/browser";
import { ReportPreview } from "../src/preview.ts";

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
