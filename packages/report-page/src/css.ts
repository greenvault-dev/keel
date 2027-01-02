import { FORM_BREAKPOINT_PX } from "@keel-kit/device";
import type { Theme } from "@keel-kit/theme";
import { projectDocument } from "@keel-kit/theme/web";
import { LISTEN_CSS } from "./listen.ts";

type Form = Parameters<typeof projectDocument>[2];
type Mode = Parameters<typeof projectDocument>[1];

const PHONE = `(max-width:${FORM_BREAKPOINT_PX - 0.02}px)`;
// A framed section has its full width from here on. Below, drawings made for paper fit, and below that those for a phone.
const WIDE_PX = 1024;
const MIDDLE = `(max-width:${WIDE_PX - 0.02}px)`;
const NARROW = "(max-width:699.98px)";

function tokens(theme: Theme, mode: Mode, form: Form): string {
  const block = projectDocument(theme, mode, form);
  return block.slice(block.indexOf("{") + 1, -1);
}

/**
 * The theme's values for a standalone file. The root follows the system unless `data-mode` names a mode.
 * Paper always takes the light values.
 */
export function themeCss(theme: Theme): string {
  const light = ":root";
  const dark = ':root:not([data-mode="light"])';
  const chosen = ':root[data-mode="dark"]';
  const darkWide = tokens(theme, "dark", "desktop");
  const darkPhone = tokens(theme, "dark", "phone");
  return [
    `${light}{${tokens(theme, "light", "desktop")}}`,
    `@media screen and ${PHONE}{${light}{${tokens(theme, "light", "phone")}}}`,
    `@media screen and (prefers-color-scheme:dark){${dark}{${darkWide}}}`,
    `@media screen and (prefers-color-scheme:dark) and ${PHONE}{${dark}{${darkPhone}}}`,
    `@media screen{${chosen}{${darkWide}}}`,
    `@media screen and ${PHONE}{${chosen}{${darkPhone}}}`,
  ].join("\n");
}

function type(role: string): string {
  const v = `--ui-text-${role}`;
  return `font:var(${v}-weight) var(${v}-size)/var(${v}-line) var(${v}-font)`;
}

// One rule per tab: the chosen one hides the other panels. Without :has every panel shows.
const TAB_RULES = Array.from(
  { length: 12 },
  (_, i) =>
    `.kr-tabs:has(>.kr-tablist>label:nth-child(${i + 1})>:checked)>.kr-panel:not(:nth-child(${i + 2}))`,
)
  .map(
    (selector) =>
      `@media screen{${selector}{display:none}}@media print{.kr-tabs[data-print=chosen]${selector.slice(".kr-tabs".length)}{display:none}}`,
  )
  .join("\n");

/** The layout of every part. It reads the theme's custom properties, so an app can use it inside its own page. */
export const REPORT_CSS: string = `
.kr-report,.kr-report *{box-sizing:border-box}
.kr-report{display:flex;flex-direction:column;gap:var(--ui-space-6);max-width:1020px;margin:0 auto;padding:var(--ui-space-10) var(--ui-space-5) var(--ui-space-16);color:var(--ui-color-fg);${type("body")};overflow-wrap:break-word}
:where(.kr-report) :where(h1,h2,h3,p,ul,dl,dd,figure,table){margin:0}
.kr-report a{color:var(--ui-color-accent)}
.kr-report :is(a,button,summary):focus-visible{outline:2px solid var(--ui-color-focus);outline-offset:2px}
.kr-masthead{display:flex;flex-direction:column;gap:var(--ui-space-2)}
.kr-top{display:flex;align-items:center;justify-content:space-between;gap:var(--ui-space-4)}
.kr-top:not(:empty){margin-bottom:var(--ui-space-5)}
.kr-logo :is(img,svg){display:block;max-height:32px;width:auto;max-width:200px}
.kr-masthead h1{${type("display")};text-wrap:balance}
.kr-subtitle{${type("title3")};font-weight:400;color:var(--ui-color-fg-muted)}
.kr-facts{display:flex;flex-wrap:wrap;gap:var(--ui-space-1) var(--ui-space-5);${type("label")};color:var(--ui-color-fg-muted)}
.kr-facts div{display:flex;gap:var(--ui-space-1)}
.kr-facts dd{color:var(--ui-color-fg)}
.kr-mode{margin-left:auto;padding:var(--ui-space-1) var(--ui-space-3);border:1px solid var(--ui-color-line-strong);border-radius:var(--ui-radius-control);background:none;color:inherit;${type("label")};cursor:pointer}
.kr-report h2{${type("title3")};text-wrap:balance}
.kr-report .kr-contents h2{${type("headline")}}
.kr-contents ol{margin:var(--ui-space-2) 0 0;padding-left:var(--ui-space-5)}
.kr-verdict{${type("title3")};font-weight:400;max-width:64ch;text-wrap:pretty}
.kr-section,.kr-notes,.kr-appendix{display:flex;flex-direction:column;gap:var(--ui-space-5)}
.kr-section{min-width:0}
.kr-section[data-framed],.kr-stat{border:1px solid var(--ui-color-line);border-radius:var(--ui-radius-card);background:var(--ui-color-bg-raised)}
.kr-section[data-framed]{padding:var(--ui-space-5) var(--ui-space-6)}
.kr-head{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:baseline;gap:var(--ui-space-1) var(--ui-space-5)}
.kr-head .kr-description{width:100%;max-width:none;padding-inline-end:max(0px,100% - 80ch);${type("callout")}}
.kr-report h3{${type("headline")}}
.kr-description,.kr-report figcaption,.kr-table caption{color:var(--ui-color-fg-muted)}
.kr-section>p,.kr-fold-body>p{max-width:70ch}
.kr-grid{display:grid;grid-template-columns:var(--kr-columns);gap:var(--ui-space-5)}
.kr-grid>div{min-width:0;display:flex;flex-direction:column;gap:var(--ui-space-4)}
.kr-grid>div>.kr-section:only-child{flex:1}
.kr-card{display:flex;flex-direction:column;gap:var(--ui-space-3);flex:1;padding:var(--ui-space-5);border:1px solid var(--ui-color-line);border-radius:var(--ui-radius-card);background:var(--ui-color-bg-raised)}
.kr-stat{display:flex;flex-direction:column;gap:var(--ui-space-1);flex:1;padding:var(--ui-space-4) var(--ui-space-5)}
.kr-stat-label{${type("callout")};font-weight:500}
.kr-stat-value{display:flex;flex-wrap:wrap;align-items:baseline;gap:0 var(--ui-space-2);${type("display")};font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
.kr-stat-base{${type("footnote")};color:var(--ui-color-fg-muted)}
.kr-delta{${type("label")};color:var(--ui-color-fg-muted)}
.kr-delta[data-tone=positive]{color:var(--ui-status-success-fg)}
.kr-delta[data-tone=negative]{color:var(--ui-status-danger-fg)}
.kr-pairs{display:grid;grid-template-columns:fit-content(60%) minmax(0,1fr);gap:var(--ui-space-2) var(--ui-space-5)}
.kr-pairs div{display:grid;grid-column:1/-1;grid-template-columns:subgrid}
.kr-pairs dt{color:var(--ui-color-fg-muted)}
.kr-table{width:100%;border-collapse:collapse;${type("callout")};font-variant-numeric:tabular-nums}
.kr-table caption{text-align:left;padding-bottom:var(--ui-space-2);${type("label")}}
.kr-table caption.kr-unseen{position:absolute;width:1px;height:1px;padding:0;overflow:hidden;clip-path:inset(50%)}
.kr-table :is(th,td){padding:var(--ui-space-2) var(--ui-space-3) var(--ui-space-2) 0;text-align:left;vertical-align:top;border-bottom:1px solid var(--ui-color-line);font-weight:400}
.kr-table :is(th,td):last-child{padding-right:0}
.kr-table thead th{${type("label")};color:var(--ui-color-fg-muted);border-bottom-color:var(--ui-color-line-strong);vertical-align:bottom}
.kr-table .kr-row-group th{padding-top:var(--ui-space-4);font-weight:600}
.kr-table td.kr-end{white-space:nowrap}
.kr-table .kr-end{text-align:right}
.kr-table .kr-end+:not(.kr-end){padding-left:var(--ui-space-5)}
.kr-scroll{overflow-x:auto;min-width:0}
.kr-figure{display:flex;flex-direction:column;gap:var(--ui-space-3)}
.kr-drawing svg{display:block;max-width:100%;height:auto}
.kr-groups{display:grid;grid-auto-flow:column;grid-auto-columns:minmax(0,1fr);border-block:1px solid var(--ui-color-line)}
.kr-groups div{padding:var(--ui-space-3) var(--ui-space-4)}
.kr-groups div:first-child{padding-left:0}
.kr-groups div+div{border-left:1px solid var(--ui-color-line)}
.kr-groups dt{${type("headline")}}
.kr-groups dt[style]::before{content:"";display:inline-block;width:10px;height:10px;margin-right:var(--ui-space-2);border-radius:50%;background:var(--kr-group)}
.kr-groups div:nth-child(2) dt::before{border-radius:2px}
.kr-groups div:nth-child(3) dt::before{border-radius:0;clip-path:polygon(50% 0,100% 100%,0 100%)}
.kr-groups dd{${type("label")};font-weight:400;color:var(--ui-color-fg-muted)}
.kr-tablist{display:flex;flex-wrap:wrap;gap:0 var(--ui-space-5);border-bottom:1px solid var(--ui-color-line)}
.kr-tablist label{padding:var(--ui-space-2) 0;margin-bottom:-1px;border-bottom:2px solid transparent;color:var(--ui-color-fg-muted);cursor:pointer;${type("callout")}}
.kr-tablist input{position:absolute;opacity:0;pointer-events:none}
.kr-tablist label:has(:checked){color:var(--ui-color-fg);border-color:var(--ui-color-accent)}
.kr-tablist label:has(:focus-visible){outline:2px solid var(--ui-color-focus);outline-offset:2px}
.kr-panel{display:flex;flex-direction:column;gap:var(--ui-space-4);padding-top:var(--ui-space-4)}
.kr-toggle>label{display:flex;justify-content:flex-end;align-items:center;gap:var(--ui-space-2);color:var(--ui-color-fg-muted);cursor:pointer;${type("label")}}
.kr-toggle input{accent-color:var(--ui-color-accent);margin:0}
.kr-toggle:has(>label>:checked)>.kr-off,.kr-toggle:not(:has(>label>:checked))>.kr-on{display:none}
${TAB_RULES}
${LISTEN_CSS}
.kr-legend{display:flex;flex-wrap:wrap;gap:var(--ui-space-1) var(--ui-space-4);${type("label")}}
.kr-report figcaption{display:flex;flex-direction:column;${type("footnote")}}
.kr-fold{border-block:1px solid var(--ui-color-line)}
.kr-fold+.kr-fold{border-top:0;margin-top:calc(-1*var(--ui-space-5))}
.kr-fold summary{padding:var(--ui-space-3) 0;cursor:pointer;${type("callout")};font-weight:500}
:is([data-framed],.kr-listen)>.kr-fold:last-child{border-bottom:0;margin-bottom:calc(-1*var(--ui-space-3))}
.kr-fold-body{display:flex;flex-direction:column;gap:var(--ui-space-4);padding-bottom:var(--ui-space-5)}
.kr-notes{${type("callout")};color:var(--ui-color-fg-muted)}
.kr-report .kr-notes h2{${type("headline")};color:var(--ui-color-fg)}
.kr-notes ul{padding-left:var(--ui-space-5);display:grid;gap:var(--ui-space-1)}
@media screen{
.kr-drawing:not([data-on~=wide]),.kr-appendix,.kr-panel-label,.kr-see{display:none}
}
@media screen and (min-width:${WIDE_PX}px){.kr-listen-row{grid-template-columns:140px minmax(0,1fr);gap:var(--ui-space-4)}}
@media screen and ${MIDDLE}{.kr-drawing:not([data-on~=paper]){display:none}.kr-drawing[data-on~=paper]{display:block}}
@media screen and ${NARROW}{.kr-drawing:not([data-on~=narrow]){display:none}.kr-drawing[data-on~=narrow]{display:block}}
@media screen and (min-width:${FORM_BREAKPOINT_PX}px){.kr-section:has(>.kr-head+.kr-toggle){display:grid;grid-template-columns:minmax(0,1fr) auto;column-gap:var(--ui-space-5);align-items:start}
.kr-head+.kr-toggle{display:contents}
.kr-section:has(>.kr-head+.kr-toggle)>:not(.kr-head,.kr-toggle),.kr-head+.kr-toggle>div{grid-column:1/-1;min-width:0}}
@media screen and ${PHONE}{
.kr-report{gap:var(--ui-space-5);padding:var(--ui-space-6) var(--ui-space-4)}
.kr-section[data-framed]{padding:var(--ui-space-4)}
.kr-toggle>label{justify-content:flex-start;margin-bottom:var(--ui-space-3)}
.kr-groups{grid-auto-flow:row}
.kr-groups div,.kr-groups div+div{padding:var(--ui-space-3) 0;border-left:0}
.kr-groups div+div{border-top:1px solid var(--ui-color-line)}
.kr-grid{grid-template-columns:minmax(0,1fr)}
.kr-now{height:3em;white-space:normal}
.kr-table,.kr-table :is(tbody,tr,th,td,caption){display:block}
.kr-table thead{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}
.kr-table tr{padding:var(--ui-space-3) 0;border-bottom:1px solid var(--ui-color-line)}
.kr-table tbody :is(th,td),.kr-table tbody td.kr-end,.kr-table tbody .kr-end+:not(.kr-end){display:flex;justify-content:space-between;gap:var(--ui-space-4);padding:2px 0;border:0;text-align:right}
.kr-table tbody th{font-weight:600;text-align:left}
.kr-table tbody td:empty{display:none}
.kr-table tbody td::before{content:attr(data-label);text-align:left;color:var(--ui-color-fg-muted)}
}
@media print{
.kr-drawing:not([data-on~=paper]),.kr-top:not(:has(>:not(.kr-mode))),.kr-mode,.kr-tablist,.kr-toggle>label,.kr-fold[data-print=omit],.kr-fold[data-print=appendix]>.kr-fold-body,.kr-appendix .kr-see{display:none}
.kr-see::before{content:" \\2192\\a0 "}
.kr-see{font-weight:400;color:var(--ui-color-fg-muted)}
.kr-report{display:block;max-width:none;padding:0;font-size:10pt;line-height:1.45}
.kr-report>*+*{margin-top:8mm}
.kr-report>.kr-appendix{margin-top:0}
.kr-fold+.kr-fold{margin-top:0}
.kr-section[data-framed]{padding:0;border:0;background:none}
.kr-stat{padding:3mm 4mm}
.kr-panel{padding-top:0}
.kr-panel+.kr-panel{margin-top:6mm}
.kr-panel-label{font-weight:600}
:is(.kr-panel-label,.kr-panel>p){break-after:avoid}
.kr-panel{break-inside:avoid}
.kr-words-columns{grid-template-columns:repeat(auto-fit,minmax(45mm,1fr));break-inside:avoid}
.kr-row-group,.kr-row-group~tr:not(:last-child,:has(+.kr-row-group)){break-after:avoid}
.kr-notes{break-inside:avoid}
.kr-scroll{overflow:visible}
.kr-table tbody :is(th,td):not(.kr-end){overflow-wrap:anywhere}
.kr-section,.kr-notes,.kr-appendix,.kr-fold-body,.kr-panel{display:block}
:is(.kr-section,.kr-notes,.kr-appendix,.kr-fold-body,.kr-panel)>*+*{margin-top:4mm}
.kr-masthead h1{font-size:20pt;line-height:1.2}
.kr-subtitle{font-size:12pt;line-height:1.35}
.kr-verdict{font-size:13pt;line-height:1.35;max-width:none}
.kr-report h2{font-size:14pt;line-height:1.3}
.kr-report :is(h3,summary){font-size:10.5pt;line-height:1.4}
.kr-stat-value{font-size:18pt;line-height:1.2}
:is(.kr-table,.kr-notes){font-size:9pt;line-height:1.4}
.kr-report p{orphans:3;widows:3;max-width:none}
.kr-report :is(h1,h2,h3,caption,summary),.kr-head{break-after:avoid}
.kr-report :is(.kr-figure,.kr-stat,.kr-card,.kr-listen-row,.kr-groups,.kr-head,.kr-pairs div,tr,li),.kr-masthead{break-inside:avoid}
.kr-drawing svg{max-height:200mm}
.kr-table thead{display:table-header-group;break-after:avoid}
.kr-fold summary{list-style:none}
.kr-fold summary::-webkit-details-marker{display:none}
.kr-fold[data-print=open]::details-content{content-visibility:visible;display:block;height:auto}
.kr-appendix{break-before:page}
.kr-report *{print-color-adjust:exact;-webkit-print-color-adjust:exact}
}`.trim();
