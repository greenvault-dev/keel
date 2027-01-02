import { InvariantError } from "@keel-kit/result/invariant";
import type { Theme } from "@keel-kit/theme";
import { REPORT_CSS, themeCss } from "./css.ts";
import { type Content, escape, type Part, render, words, wrap } from "./html.ts";
import { LISTEN_SCRIPT } from "./listen.ts";
import { type Paper, pageCss } from "./paper.ts";
import { APPENDIX_POINTER } from "./parts.ts";

export interface ReportOptions {
  readonly title: string;
  readonly subtitle?: string;
  /** Period, date, source: short facts under the title. */
  readonly facts?: readonly { readonly key: string; readonly value: string }[];
  /** An `img` with a data URL, or an `svg`. */
  readonly logo?: Part;
  /** What a reader needs first, such as the verdict and the headline numbers. It stands before the contents list. */
  readonly lead?: Content;
  /** The heading of a contents list over the sections that have an id. Left out, there is no list. */
  readonly contentsTitle?: string;
  /** The heading of the appendix on paper. Needed once a fold-out prints there. */
  readonly appendixTitle?: string;
  readonly children: Content;
}

const MODE_CLASS = "kr-mode";

/** The report as one element, for a page that brings its own theme variables and `REPORT_CSS`. */
export function reportBody(o: ReportOptions, modeButton = ""): string {
  const lead = o.lead === undefined ? undefined : render(o.lead);
  const body = render(lead === undefined ? o.children : [{ ...lead, html: "" }, o.children]);
  if (body.appendix.length > 0 && o.appendixTitle === undefined)
    throw new InvariantError(
      "A fold-out prints in the appendix, so the report needs an appendixTitle.",
    );
  const twice = body.ids.find((id, i) => body.ids.indexOf(id) !== i);
  if (twice !== undefined)
    throw new InvariantError(`Two parts of the report have the id "${twice}".`);
  const pointer = `<span class="kr-see">${escape(o.appendixTitle ?? "")}</span>`;
  const facts = (o.facts ?? []).map(
    (fact) => `<div><dt>${escape(fact.key)}</dt><dd>${escape(fact.value)}</dd></div>`,
  );
  const logo =
    o.logo === undefined ? "" : wrap(o.logo, (html) => `<div class="kr-logo">${html}</div>`).html;
  const contents =
    o.contentsTitle === undefined || body.contents.length === 0
      ? ""
      : `<nav class="kr-contents">${words("h2", "kr-title", o.contentsTitle)}<ol>${body.contents
          .map((entry) => `<li><a href="#${escape(entry.id)}">${escape(entry.title)}</a></li>`)
          .join("")}</ol></nav>`;
  const appendix =
    body.appendix.length === 0
      ? ""
      : `<section class="kr-appendix">${words("h2", "kr-title", o.appendixTitle)}${body.appendix
          .map((entry) => `${words("h3", "kr-title", entry.title)}${entry.html}`)
          .join("\n")}</section>`;
  const html =
    `<article class="kr-report"><header class="kr-masthead"><div class="kr-top">${logo}${modeButton}</div>` +
    `<h1>${escape(o.title)}</h1>${words("p", "kr-subtitle", o.subtitle)}` +
    `${facts.length === 0 ? "" : `<dl class="kr-facts">${facts.join("")}</dl>`}</header>\n` +
    `${lead?.html ?? ""}\n${contents}${body.html}\n${appendix}</article>`;
  return html.replaceAll(APPENDIX_POINTER, pointer);
}

export interface ReportFileOptions extends ReportOptions {
  readonly theme: Theme;
  /** The language of the words, such as "en". */
  readonly lang: string;
  readonly paper: Paper;
  /** Starts in the theme's own mode when left out. */
  readonly mode?: Theme["defaultMode"];
  /** The words of a button that switches between light and dark. Left out, there is no button and no script. */
  readonly modeSwitch?: { readonly light: string; readonly dark: string };
}

// The button names the mode it switches to.
const MODE_SCRIPT = `(()=>{const r=document.documentElement,b=document.querySelector(".${MODE_CLASS}"),q=matchMedia("(prefers-color-scheme: dark)");
const dark=()=>r.dataset.mode?r.dataset.mode==="dark":q.matches;const show=()=>{b.textContent=dark()?b.dataset.light:b.dataset.dark};
b.onclick=()=>{r.dataset.mode=dark()?"light":"dark";show()};q.addEventListener("change",show);b.hidden=false;show()})();`;

/** The report as one HTML file. Its content policy blocks every request, so it works offline and from a mail. */
export function reportFile(o: ReportFileOptions): string {
  const mode = o.mode ?? o.theme.defaultMode;
  const button =
    o.modeSwitch === undefined
      ? ""
      : `<button type="button" class="${MODE_CLASS}" hidden data-light="${escape(o.modeSwitch.light)}" data-dark="${escape(o.modeSwitch.dark)}"></button>`;
  const sound = render([o.lead ?? [], o.children]).sound;
  const body = reportBody(o, button);
  if (/<(?:audio|img|image|source|video)\s[^>]*?\b(?:href|src)=["']?(?!["']?data:)/i.test(body))
    throw new InvariantError(
      "A report file blocks every request, so its images and sound have to be data URLs.",
    );
  if (o.lang.trim() === "")
    throw new InvariantError("A report file needs its language, such as en.");
  const script = (sound ? LISTEN_SCRIPT : "") + (o.modeSwitch === undefined ? "" : MODE_SCRIPT);
  const scripts = script === "" ? "'none'" : "'unsafe-inline'";
  const policy = `default-src 'none';style-src 'unsafe-inline';img-src data:;font-src data:;media-src data:;script-src ${scripts}`;
  const css = [
    themeCss(o.theme),
    "html{background:var(--ui-color-bg)}body{margin:0}@media print{html{background:#fff}}",
    REPORT_CSS,
    pageCss(o.paper, o.title),
  ].join("\n");
  return `<!doctype html>
<html lang="${escape(o.lang)}"${mode === "system" ? "" : ` data-mode="${mode}"`}>
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${policy}">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escape(o.title)}</title>
<style>${css}</style>
</head>
<body>
${body}
${script === "" ? "" : `<script>${script}</script>\n`}</body>
</html>
`;
}
