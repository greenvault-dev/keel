import { useLabel } from "@keel-kit/copy/react";
import type { ReportPreviewProps } from "@keel-kit/ui-contracts";
import { createElement, type ReactElement, useContext } from "react";
import { DocumentStyle, Frame } from "./frame.ts";

const escape = (s: string) =>
  s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
/** Only text enters this document. The rendition has no script, URL, navigation or style input. */
export function ReportPreview({ title, sections, onError }: ReportPreviewProps): ReactElement {
  const style = useContext(DocumentStyle);
  const label = useLabel().text(title);
  const body = sections
    .map((section) => {
      if (section.kind === "table")
        return (
          "<table>" +
          section.rows
            .map((row, i) => {
              const tag = i === 0 ? "th" : "td";
              return (
                "<tr>" +
                row
                  .map((text, column) => {
                    const kind = section.numeric?.includes(column) ? ' class="n"' : "";
                    return "<" + tag + kind + ">" + escape(text) + "</" + tag + ">";
                  })
                  .join("") +
                "</tr>"
              );
            })
            .join("") +
          "</table>"
        );
      const tag = section.kind === "heading" ? "h2" : "p";
      return "<" + tag + ">" + escape(section.text) + "</" + tag + ">";
    })
    .join("");
  const srcDoc =
    "<!doctype html><meta charset=\"utf-8\"><meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'\"><title>" +
    escape(label) +
    "</title><style>" +
    style +
    "body{font:var(--ui-text-body-weight) var(--ui-text-body-size)/var(--ui-text-body-line) var(--ui-text-body-font);color:var(--ui-color-fg);background:var(--ui-color-bg-raised);margin:0;padding:var(--ui-space-3);overflow-wrap:anywhere}" +
    "p{margin:var(--ui-space-4) 0}h2{margin:var(--ui-space-5) 0 var(--ui-space-3);font:var(--ui-text-title2-weight) var(--ui-text-title2-size)/var(--ui-text-title2-line) var(--ui-font-display)}h2:first-child{font-size:var(--ui-text-title1-size);line-height:var(--ui-text-title1-line);letter-spacing:-.025em}body>:first-child{margin-top:0}" +
    "table{width:100%;border-collapse:collapse;font-size:var(--ui-text-callout-size);font-variant-numeric:tabular-nums}th,td{box-sizing:border-box;height:var(--ui-size-row);padding:var(--ui-space-2);vertical-align:middle;border-bottom:1px solid var(--ui-color-line,currentColor);text-align:start}.n{text-align:end}th{font-weight:var(--ui-text-headline-weight);font-size:var(--ui-text-footnote-size);line-height:var(--ui-text-footnote-line);color:var(--ui-color-fg-muted)}p{white-space:pre-wrap}</style>" +
    body;
  return createElement(Frame, { className: "ui-document-preview", title: label, srcDoc, onError });
}
