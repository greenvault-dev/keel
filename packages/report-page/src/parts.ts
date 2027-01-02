import type { CardProps, GridProps, StatProps, TableColumn } from "@keel-kit/ui-contracts";
import { type Content, escape, type Part, render, trusted, words, wrap } from "./html.ts";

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
  readonly children: Content;
}

export function section(o: SectionOptions): Part {
  const level = o.level ?? 2;
  const id = o.id === undefined ? "" : ` id="${escape(o.id)}"`;
  const body = wrap(
    render(o.children),
    (html) =>
      `<section class="kr-section"${id}><div class="kr-head">${words(`h${level}`, "kr-title", o.title)}` +
      `${words("p", "kr-description", o.description)}</div>\n${html}</section>`,
  );
  return o.id === undefined
    ? body
    : { ...body, contents: [{ id: o.id, title: o.title }, ...body.contents] };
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
  readonly columns: readonly (Pick<TableColumn, "id" | "align"> & { readonly label: string })[];
  readonly rows: readonly {
    readonly id: string;
    readonly cells: Readonly<Record<string, string>>;
  }[];
}

/** The first column names the row. On a phone each row becomes a block with its column names. */
export function table(o: TableOptions): Part {
  const align = (column: TableOptions["columns"][number]) =>
    column.align === "end" ? ' class="kr-end"' : "";
  const head = o.columns.map((c) => `<th scope="col"${align(c)}>${escape(c.label)}</th>`).join("");
  const rows = o.rows.map((row) => {
    const cells = o.columns.map((c, i) => {
      const text = escape(row.cells[c.id] ?? "");
      return i === 0
        ? `<th scope="row" role="rowheader"${align(c)}>${text}</th>`
        : `<td role="cell" data-label="${escape(c.label)}"${align(c)}>${text}</td>`;
    });
    return `<tr role="row">${cells.join("")}</tr>`;
  });
  return trusted(
    `<table class="kr-table" role="table"><caption>${escape(o.label)}</caption>` +
      `<thead role="rowgroup"><tr role="row">${head}</tr></thead><tbody role="rowgroup">${rows.join("\n")}</tbody></table>`,
  );
}

export interface FigureFrameOptions {
  readonly title: string;
  readonly description?: string;
  /** The drawing at the width of the page. Without the other two it is scaled to fit. */
  readonly figure: Part;
  /** The same drawing in its narrow layout, for a phone. */
  readonly narrow?: Part;
  /** The same drawing at `paperWidth`, for print. */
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
  ].map((view) => `<div class="kr-drawing" data-on="${view.on.join(" ")}">${view.part.html}</div>`);
  const legend =
    o.legend === undefined ? "" : `<div class="kr-legend">${render(o.legend).html}</div>`;
  const remarks = words("span", "kr-caption", o.caption) + words("span", "kr-source", o.source);
  return trusted(
    `<figure class="kr-figure"><div class="kr-head">${words("h3", "kr-title", o.title)}` +
      `${words("p", "kr-description", o.description)}</div>${legend}${views.join("")}` +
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

/** Detail on demand. With "appendix" the content is in the file twice, so it must not carry element ids. */
export function foldOut(o: FoldOutOptions): Part {
  const inner = render(o.children);
  const open = o.open === true ? " open" : "";
  const part = wrap(
    inner,
    (html) =>
      `<details class="kr-fold" data-print="${o.print}"${open}><summary>${escape(o.title)}</summary>` +
      `<div class="kr-fold-body">${html}</div></details>`,
  );
  return o.print === "appendix"
    ? { ...part, appendix: [{ title: o.title, html: inner.html }, ...part.appendix] }
    : part;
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
