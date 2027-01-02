import { escapeAttribute } from "@keel-kit/base";
import { InvariantError } from "@keel-kit/result/invariant";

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
  /** Ids taken by sections, tabs and strips. Each may occur once on a page. */
  readonly ids: readonly string[];
  /** Holds sound, so the page needs `LISTEN_SCRIPT`. */
  readonly sound: boolean;
}

/** What a part can hold. A string is text: it is escaped and becomes a paragraph. */
export type Content = Part | string | readonly Content[];

/** Markup from a trusted writer, such as the SVG of a figure. It is inserted as it is, never escaped. */
export function trusted(html: string): Part {
  if (typeof html !== "string")
    throw new InvariantError(
      "trusted takes markup as a string, such as trusted(figureSvg(drawing)).",
    );
  return { html, contents: [], appendix: [], ids: [], sound: false };
}

export function escape(text: string): string {
  return escapeAttribute(text);
}

function isList(content: Content): content is readonly Content[] {
  return Array.isArray(content);
}

/** A part as it is. The types say so already, but a file run without a type check gets a clear error this way. */
export function asPart(part: Part): Part {
  const given: unknown = part;
  if (typeof given === "object" && given !== null && "ids" in given) return part;
  const what =
    typeof given === "string" ? "a string, which goes through trusted first" : String(given);
  throw new InvariantError(`A report holds text and parts, but got ${what}.`);
}

export function render(content: Content): Part {
  if (typeof content === "string") return trusted(`<p>${escape(content)}</p>`);
  if (!isList(content)) return asPart(content);
  const parts = content.map(render);
  return {
    html: parts.map((p) => p.html).join("\n"),
    contents: parts.flatMap((p) => p.contents),
    appendix: parts.flatMap((p) => p.appendix),
    ids: parts.flatMap((p) => p.ids),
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
