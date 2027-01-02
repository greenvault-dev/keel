import { CopyProvider } from "@keel-kit/copy/react";
import type { ExportPlan } from "@keel-kit/documents";
import { ExportDocument, slidePaper } from "@keel-kit/report-ui/export";
import { fitSlideArtwork, SlideArt, slideArtCopy } from "@keel-kit/report-ui/presentation";
import art from "@keel-kit/report-ui/slide-art.css?raw";
import { renderToStaticMarkup } from "react-dom/server";

export const printLayout = fitSlideArtwork;
const paper = `
@page {size:A4;margin:20mm}
body{margin:0;font:12pt/1.5 system-ui,sans-serif}
article{white-space:pre-wrap;overflow-wrap:anywhere}
h2{font-size:16pt;break-after:avoid}
table{width:100%;border-collapse:collapse;table-layout:fixed}
td,th{border-bottom:1pt solid currentColor;padding:.4em;text-align:left}
tr{break-inside:avoid}
`;
const slides = `
@page {size: ${slidePaper.width}px ${slidePaper.height}px; margin:0}
*{box-sizing:border-box;print-color-adjust:exact}
body{margin:0;width:${slidePaper.width}px}
.ui-slide-art{break-inside:avoid}
.ui-slide-art + .ui-slide-art{break-before:page}
`;

/** Only audience-visible words and graphics. No editor or surrounding workspace. */
export function printMarkup({ content, title }: ExportPlan, locale: string) {
  if (content.kind === "workbook") throw new Error("Unsupported format");
  const body =
    content.kind === "slides" ? (
      <CopyProvider
        namespaces={[slideArtCopy]}
        defaultLocale={locale}
        systemLocales={() => [locale]}
      >
        {content.slides.map((slide, index) => (
          <SlideArt
            key={slide.id}
            slide={slide}
            index={index}
            count={content.slides.length}
            title={title}
          />
        ))}
      </CopyProvider>
    ) : (
      <ExportDocument report={content.report} />
    );
  const html =
    "<!doctype html>" +
    renderToStaticMarkup(
      <html lang={locale}>
        <head>
          <meta charSet="utf-8" />
        </head>
        <body>{body}</body>
      </html>,
    );
  return { html, css: content.kind === "slides" ? art + slides : paper };
}
