import { escapeAttribute } from "@keel-kit/base";

/** A section the contents list can point at. */
export interface ContentsEntry {
  readonly id: string;
  readonly title: string;
}

/** Detail that moves to the end of the report on paper. */
export interface AppendixEntry {
  readonly title: string;
  readonly html: string;
}

/** A finished piece of a report: its markup, and what the page collects from it. */
export interface Part {
  readonly html: string;
  readonly contents: readonly ContentsEntry[];
  readonly appendix: readonly AppendixEntry[];
  /** Holds sound, so the page needs `LISTEN_SCRIPT`. */
  readonly sound: boolean;
}

/** What a part can hold. A string is text: it is escaped and becomes a paragraph. */
export type Content = Part | string | readonly Content[];

/** Markup from a trusted writer, such as the SVG of a figure. It is inserted as it is, never escaped. */
export function trusted(html: string): Part {
  return { html, contents: [], appendix: [], sound: false };
}

export function escape(text: string): string {
  return escapeAttribute(text);
}

function isList(content: Content): content is readonly Content[] {
  return Array.isArray(content);
}

export function render(content: Content): Part {
  if (typeof content === "string") return trusted(`<p>${escape(content)}</p>`);
  if (!isList(content)) return content;
  const parts = content.map(render);
  return {
    html: parts.map((p) => p.html).join("\n"),
    contents: parts.flatMap((p) => p.contents),
    appendix: parts.flatMap((p) => p.appendix),
    sound: parts.some((p) => p.sound),
  };
}

/** The part with its markup wrapped. What the page collects from it passes through. */
export function wrap(part: Part, markup: (html: string) => string): Part {
  return { ...part, html: markup(part.html) };
}

/** An element with its text escaped, or nothing when there is no text. */
export function words(tag: string, className: string, text: string | undefined): string {
  return text === undefined ? "" : `<${tag} class="${className}">${escape(text)}</${tag}>`;
}
