import { useLabel } from "@keel-kit/copy/react";
import type { ReportPreviewProps } from "@keel-kit/ui-contracts";
import { createElement, type ReactElement } from "react";
import { Frame } from "./frame.ts";

const escape = (s: string) =>
  s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
/** Only text enters this document. The rendition has no script, URL, navigation or style input. */
export function ReportPreview({ title, sections, onError }: ReportPreviewProps): ReactElement {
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
                row.map((text) => "<" + tag + ">" + escape(text) + "</" + tag + ">").join("") +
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
    "</title><style>body{font:1rem/1.5 system-ui;overflow-wrap:anywhere}table{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums}th,td{padding:.4em;border-bottom:1px solid;text-align:start}p{white-space:pre-wrap}</style>" +
    body;
  return createElement(Frame, { className: "ui-report-preview", title: label, srcDoc, onError });
}
