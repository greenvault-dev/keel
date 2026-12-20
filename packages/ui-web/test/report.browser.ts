import { CopyProvider } from "@keel-kit/copy/react";
import type { CommentMapping, Report } from "@keel-kit/documents";
import { createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { ReportPreview } from "../src/preview.ts";
import { ReportEditor } from "../src/report-editor.ts";

it("restores selection, splits a paragraph with its comment and keeps preview text inert", async () => {
  const node = document.createElement("div");
  document.body.append(node);
  const root = createRoot(node);
  const range = { id: "p", from: 5, to: 11 };
  const changed = vi.fn<(content: Report, mappings: CommentMapping[]) => void>();
  try {
    root.render(
      h(CopyProvider, {
        defaultLocale: "en",
        namespaces: [],
        children: [
          h(ReportEditor, {
            key: "edit",
            value: { blocks: [{ kind: "paragraph", id: "p", text: "Keep anchor", marks: [] }] },
            readOnly: false,
            focus: true,
            label: { data: "Edit" },
            selection: { ...range, to: 5 },
            anchors: [{ id: "note", range }],
            nextId: () => "split",
            onSelection: () => {},
            onChange: changed,
            onConflict: () => {},
          }),
          h(ReportPreview, {
            key: "read",
            title: { data: "Preview" },
            sections: [{ kind: "paragraph", text: "<img src=x>" }],
            onError: () => {},
          }),
        ],
      }),
    );
    await vi.waitFor(() =>
      expect(node.querySelector("[data-report-editor]")).toBe(document.activeElement),
    );
    const frame = node.querySelector("iframe");
    expect(frame?.getAttribute("sandbox")).toBe("");
    expect(frame?.srcdoc).toContain("default-src 'none'");
    expect(frame?.srcdoc).toContain("&lt;img src=x&gt;");
    const event = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    document.activeElement?.dispatchEvent(event);
    expect(changed).toHaveBeenCalledWith(
      {
        blocks: [
          { id: "p", kind: "paragraph", text: "Keep ", marks: [] },
          { id: "split", kind: "paragraph", text: "anchor", marks: [] },
        ],
      },
      [{ id: "note", range: { id: "split", from: 0, to: 6 } }],
    );
  } finally {
    root.unmount();
    node.remove();
  }
});
