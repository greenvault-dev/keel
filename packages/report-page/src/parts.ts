import { InvariantError } from "@keel-kit/result/invariant";
import type { CardProps, GridProps, StatProps, TableColumn } from "@keel-kit/ui-contracts";
import { asPart, type Content, escape, type Part, render, trusted, words, wrap } from "./html.ts";

/** The answer in one or two sentences, at the top of the report. */
export function verdict(text: string): Part {
  return trusted(words("p", "kr-verdict", text));
}

export interface SectionOptions {
  readonly title: string;
  /** One line under the title. */
  readonly description?: string;
  /** Names the section for links and the contents list. */
  readonly id?: string;
  /** The heading level: 3 for a section inside a section. */
  readonly level?: 2 | 3;
  /** Stands in a frame of its own. That is the default for level 2. */
  readonly framed?: boolean;
  /** Beside the title, such as a legend. */
  readonly aside?: Content;
  readonly children: Content;
}

export function section(o: SectionOptions): Part {
  const level = o.level ?? 2;
  const id = o.id === undefined ? "" : ` id="${escape(o.id)}"`;
  const framed = (o.framed ?? level === 2) ? " data-framed" : "";
  const aside = o.aside === undefined ? "" : `<div class="kr-legend">${render(o.aside).html}</div>`;
  const body = wrap(
    render(o.children),
    (html) =>
      `<section class="kr-section"${id}${framed}><div class="kr-head">${words(`h${level}`, "kr-title", o.title)}${aside}` +
      `${words("p", "kr-description", o.description)}</div>\n${html}</section>`,
  );
  return o.id === undefined
    ? body
    : {
        ...body,
        ids: [o.id, ...body.ids],
        contents: [{ id: o.id, title: o.title }, ...body.contents],
      };
}

export interface GridOptions extends Pick<GridProps, "columns" | "minColumn"> {
  readonly children: readonly Content[];
}

/** Columns side by side, one below the other on a phone. Each child is one cell. */
export function grid(o: GridOptions): Part {
  const columns =
    o.columns === "fit"
      ? `repeat(auto-fit,minmax(min(100%,${o.minColumn ?? 180}px),1fr))`
      : `repeat(${o.columns},minmax(0,1fr))`;
  const cells = o.children.map((child) => wrap(render(child), (html) => `<div>${html}</div>`));
  return wrap(
    render(cells),
    (html) => `<div class="kr-grid" style="--kr-columns:${columns}">${html}</div>`,
  );
}

export interface CardOptions {
  readonly title?: string;
  readonly subtitle?: string;
  readonly variant?: CardProps["variant"];
  readonly children: Content;
}

export function card(o: CardOptions): Part {
  const variant = o.variant === undefined ? "" : ` data-variant="${o.variant}"`;
  return wrap(
    render(o.children),
    (html) =>
      `<div class="kr-card"${variant}>${words("h3", "kr-title", o.title)}` +
      `${words("p", "kr-description", o.subtitle)}${html}</div>`,
  );
}

export interface HeadlineOptions extends Pick<StatProps, "deltaTone"> {
  readonly label: string;
  readonly value: string;
  /** What the number is a share of or counts, such as "of 120 conversations". */
  readonly base: string;
  readonly delta?: string;
}

/** A headline number. Its base is required, because a share says little without it. */
export function headline(o: HeadlineOptions): Part {
  const tone = o.deltaTone === undefined ? "" : ` data-tone="${o.deltaTone}"`;
  const delta =
    o.delta === undefined ? "" : `<span class="kr-delta"${tone}>${escape(o.delta)}</span>`;
  return trusted(
    `<div class="kr-stat">${words("p", "kr-stat-label", o.label)}` +
      `<p class="kr-stat-value">${escape(o.value)}${delta}</p>${words("p", "kr-stat-base", o.base)}</div>`,
  );
}

export interface KeyValueOptions {
  readonly items: readonly { readonly key: string; readonly value: string }[];
}

export function keyValue(o: KeyValueOptions): Part {
  const rows = o.items.map(
    (item) => `<div><dt>${escape(item.key)}</dt><dd>${escape(item.value)}</dd></div>`,
  );
  return trusted(`<dl class="kr-pairs">${rows.join("")}</dl>`);
}

export interface TableOptions {
  /** Shown above the table and read out as its name. */
  readonly label: string;
  /** Only read out, for a table whose section title already says it. */
  readonly labelHidden?: boolean;
  readonly columns: readonly (Pick<TableColumn, "id" | "align"> & { readonly label: string })[];
  readonly rows: readonly {
    readonly id: string;
    readonly cells: Readonly<Record<string, string>>;
    /** What this row belongs to. Rows that follow each other with the same one share a heading. */
    readonly group?: string;
  }[];
}

/** The first column names the row. On a phone each row becomes a block with its column names. */
export function table(o: TableOptions): Part {
  const align = (column: TableOptions["columns"][number]) =>
    column.align === "end" ? ' class="kr-end"' : "";
  const head = o.columns.map((c) => `<th scope="col"${align(c)}>${escape(c.label)}</th>`).join("");
  const known = new Set(o.columns.map((c) => c.id));
  const rows = o.rows.map((row, at) => {
    const stray = Object.keys(row.cells).find((key) => !known.has(key));
    if (stray !== undefined)
      throw new InvariantError(`Row "${row.id}" has a cell "${stray}", but no column has that id.`);
    const group =
      row.group === undefined || row.group === o.rows[at - 1]?.group
        ? ""
        : `<tr role="row" class="kr-row-group"><th colspan="${o.columns.length}" role="columnheader">${escape(row.group)}</th></tr>`;
    const cells = o.columns.map((c, i) => {
      const text = escape(row.cells[c.id] ?? "");
      return i === 0
        ? `<th scope="row" role="rowheader"${align(c)}>${text}</th>`
        : `<td role="cell" data-label="${escape(c.label)}"${align(c)}>${text}</td>`;
    });
    return `${group}<tr role="row">${cells.join("")}</tr>`;
  });
  return trusted(
    `<div class="kr-scroll"><table class="kr-table" role="table"><caption${o.labelHidden === true ? ' class="kr-unseen"' : ""}>${escape(o.label)}</caption>` +
      `<thead role="rowgroup"><tr role="row">${head}</tr></thead><tbody role="rowgroup">${rows.join("\n")}</tbody></table></div>`,
  );
}

export interface FigureFrameOptions {
  /** Left out when the section around it already says it. */
  readonly title?: string;
  readonly description?: string;
  /** The drawing at the width of the page. Without the other two it is scaled to fit. */
  readonly figure: Part;
  /** The same drawing in its narrow layout, for a phone. */
  readonly narrow?: Part;
  /** The same drawing at `paperWidth`, for print and for screens between a phone and a desktop. */
  readonly paper?: Part;
  readonly legend?: Content;
  readonly caption?: string;
  readonly source?: string;
}

export function figureFrame(o: FigureFrameOptions): Part {
  const views = [
    {
      on: ["wide", ...(o.narrow ? [] : ["narrow"]), ...(o.paper ? [] : ["paper"])],
      part: o.figure,
    },
    ...(o.narrow ? [{ on: ["narrow"], part: o.narrow }] : []),
    ...(o.paper ? [{ on: ["paper"], part: o.paper }] : []),
  ].map(
    (view) =>
      `<div class="kr-drawing" data-on="${view.on.join(" ")}">${asPart(view.part).html}</div>`,
  );
  const legend =
    o.legend === undefined ? "" : `<div class="kr-legend">${render(o.legend).html}</div>`;
  const remarks = words("span", "kr-caption", o.caption) + words("span", "kr-source", o.source);
  const head = words("h3", "kr-title", o.title) + words("p", "kr-description", o.description);
  return trusted(
    `<figure class="kr-figure">${head === "" ? "" : `<div class="kr-head">${head}</div>`}${legend}${views.join("")}` +
      `${remarks === "" ? "" : `<figcaption>${remarks}</figcaption>`}</figure>`,
  );
}

/** What paper shows of a fold-out: its content in place, nothing, or its content at the end of the report. */
export const FOLD_PRINTS = ["open", "omit", "appendix"] as const;
export type FoldPrint = (typeof FOLD_PRINTS)[number];

export interface FoldOutOptions {
  readonly title: string;
  readonly print: FoldPrint;
  /** Starts open on screen. */
  readonly open?: boolean;
  readonly children: Content;
}

/** The copy for paper: without sound, and with tabs that are not tied to those on screen. */
function copied(html: string): string {
  return html
    .replace(/<audio [^>]*><\/audio>/g, "")
    .replaceAll('<input type="radio" name="', '<input type="radio" name="appendix-');
}

/** Marks where paper points to the appendix. The page fills in the appendix heading. */
export const APPENDIX_POINTER = '<span class="kr-see"></span>';

/** Detail on demand. With "appendix" the content is in the file twice, so your own markup in it must not carry element ids. */
export function foldOut(o: FoldOutOptions): Part {
  if (!FOLD_PRINTS.includes(o.print))
    throw new InvariantError(`Say what paper shows of "${o.title}": ${FOLD_PRINTS.join(", ")}.`);
  const inner = render(o.children);
  const open = o.open === true ? " open" : "";
  const part = wrap(
    inner,
    (html) =>
      `<details class="kr-fold" data-print="${o.print}"${open}><summary>${escape(o.title)}${o.print === "appendix" ? APPENDIX_POINTER : ""}</summary>` +
      `<div class="kr-fold-body">${html}</div></details>`,
  );
  return o.print === "appendix"
    ? { ...part, appendix: [{ title: o.title, html: copied(inner.html) }, ...part.appendix] }
    : part;
}

export interface GroupsOptions {
  /** One to three, in the order of the theme's chart lines. */
  readonly items: readonly { readonly name: string; readonly text: string }[];
}

/** What is being compared, one column per group, each with the colour and shape its figures use. */
export function groups(o: GroupsOptions): Part {
  if (o.items.length > 3)
    throw new InvariantError("At most three groups have a colour and shape of their own.");
  const items = o.items.map((item, i) => {
    const color = ` style="--kr-group:var(--ui-chart-${i + 1})"`;
    return `<div><dt${color}>${escape(item.name)}</dt><dd>${escape(item.text)}</dd></div>`;
  });
  return trusted(`<dl class="kr-groups">${items.join("")}</dl>`);
}

const MAX_TABS = 12;

export interface TabsOptions {
  /** Unique on the page. */
  readonly id: string;
  /** What the tabs choose between, read out before them. */
  readonly label: string;
  readonly tabs: readonly { readonly label: string; readonly children: Content }[];
  /** Paper shows every tab under its label, or only the chosen one. */
  readonly print: "all" | "chosen";
}

/** The same view for several cases, one at a time. Works without a script. Sections inside stay out of the contents list, because a link cannot open a tab. */
export function tabs(o: TabsOptions): Part {
  if (o.tabs.length > MAX_TABS) throw new InvariantError(`At most ${MAX_TABS} tabs fit in a row.`);
  const choices = o.tabs.map(
    (tab, i) =>
      `<label><input type="radio" name="${escape(o.id)}"${i === 0 ? " checked" : ""}>${escape(tab.label)}</label>`,
  );
  const panels = o.tabs.map((tab) =>
    wrap(
      render(tab.children),
      (html) =>
        `<div class="kr-panel"><p class="kr-panel-label">${escape(tab.label)}</p>${html}</div>`,
    ),
  );
  const all = render(panels);
  return wrap(
    { ...all, ids: [o.id, ...all.ids], contents: [] },
    (html) =>
      `<div class="kr-tabs" data-print="${o.print}"><div class="kr-tablist" role="radiogroup" aria-label="${escape(o.label)}">${choices.join("")}</div>${html}</div>`,
  );
}

export interface ToggleOptions {
  /** What ticking the box adds, such as "Show 95% ranges". */
  readonly label: string;
  readonly off: Content;
  readonly on: Content;
  readonly checked?: boolean;
}

/** Two versions of one view behind a tick box, such as a figure with and without ranges. Paper shows the ticked one. */
export function toggle(o: ToggleOptions): Part {
  const off = wrap(render(o.off), (html) => `<div class="kr-off">${html}</div>`);
  const on = wrap(render(o.on), (html) => `<div class="kr-on">${html}</div>`);
  return wrap(
    render([off, on]),
    (html) =>
      `<div class="kr-toggle"><label><input type="checkbox"${o.checked === true ? " checked" : ""}>${escape(o.label)}</label>${html}</div>`,
  );
}

export interface NotesOptions {
  readonly title: string;
  readonly items: readonly string[];
}

/** What was looked at, how it was counted, and the limits. */
export function notes(o: NotesOptions): Part {
  return trusted(
    `<section class="kr-notes">${words("h2", "kr-title", o.title)}` +
      `<ul>${o.items.map((item) => `<li>${escape(item)}</li>`).join("")}</ul></section>`,
  );
}
