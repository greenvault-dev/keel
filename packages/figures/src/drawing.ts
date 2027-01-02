// A figure as data: a short list of shapes with absolute positions. Renderers draw the shapes themselves;
// figureSvg writes the same shapes as one string for servers, files and PDFs.
import { escapeAttribute } from "@keel-kit/base";
import { invariant } from "@keel-kit/result/invariant";
import type { Ink } from "./paint.ts";

/** How a shape is filled and stroked. Names are those of React and React Native; figureSvg writes SVG's. */
export interface FigureStyle {
  readonly fill?: Ink | "none";
  readonly stroke?: Ink;
  readonly strokeWidth?: number;
  readonly strokeLinecap?: "round";
  readonly strokeLinejoin?: "round";
  readonly strokeDasharray?: string;
  readonly opacity?: number;
}

/** One shape. `text` is set for the `text` tag only. Later shapes are drawn over earlier ones. */
export type FigureNode =
  | {
      readonly tag: "rect";
      readonly attributes: FigureStyle & {
        readonly x: number;
        readonly y: number;
        readonly width: number;
        readonly height: number;
        readonly rx?: number;
      };
      readonly text?: undefined;
    }
  | {
      readonly tag: "line";
      readonly attributes: FigureStyle & {
        readonly x1: number;
        readonly y1: number;
        readonly x2: number;
        readonly y2: number;
      };
      readonly text?: undefined;
    }
  | {
      readonly tag: "circle";
      readonly attributes: FigureStyle & {
        readonly cx: number;
        readonly cy: number;
        readonly r: number;
      };
      readonly text?: undefined;
    }
  | {
      readonly tag: "path";
      readonly attributes: FigureStyle & { readonly d: string };
      readonly text?: undefined;
    }
  | {
      readonly tag: "text";
      readonly attributes: FigureStyle & {
        readonly x: number;
        readonly y: number;
        readonly fontFamily: string;
        readonly fontSize: number;
        readonly fontWeight?: number;
        readonly textAnchor?: "start" | "middle" | "end";
      };
      readonly text: string;
    };

/** A place in the figure that stands for one thing, for a tooltip, a switch or a sound. */
export interface FigureHit {
  /** Unique in the drawing and stable for the same data. */
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  /** What is there, in words. */
  readonly label: string;
  /** The id of the conversation it belongs to, in figures of conversations. */
  readonly conversation?: string;
  /** The stretch of time it stands for, in seconds of that conversation: where a sound clip begins and ends. */
  readonly time?: { readonly from: number; readonly to: number };
}

export interface FigureDrawing {
  /** Size in px; every position is inside it. */
  readonly width: number;
  readonly height: number;
  /** The text alternative for the whole figure. */
  readonly label: string;
  readonly nodes: readonly FigureNode[];
  readonly hits: readonly FigureHit[];
}

// Everything XML 1.0 does not allow, lone surrogates included: one such character breaks a whole file.
const NOT_XML = /[^\t\n\r\u{20}-\u{D7FF}\u{E000}-\u{FFFD}\u{10000}-\u{10FFFF}]/gu;
const TAGS: readonly string[] = ["rect", "line", "circle", "path", "text"];
const text = (s: string): string => escapeAttribute(s.replace(NOT_XML, "\u{FFFD}"));

function value(name: string, v: string | number): string {
  const finite =
    typeof v === "number" ? Number.isFinite(v) : !name.endsWith(".d") || !/NaN|Infinity/.test(v);
  invariant(finite, `figureSvg: ${name} must be a finite number, but got ${v}`);
  if (typeof v === "string") return text(v);
  return String(Math.round(v * 100) / 100);
}

const attributes = (
  where: string,
  list: Readonly<Record<string, string | number | undefined>>,
): string =>
  Object.entries(list)
    .map(([name, v]) =>
      v === undefined
        ? ""
        : ` ${name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}="${value(`${where}.${name}`, v)}"`,
    )
    .join("");

/**
 * The drawing as one `<svg>` element, for a page, a file, a mail or a PDF. The same drawing gives the same
 * string. Positions are rounded to 0.01 px, path data is written as given and all text is escaped. With CSS variables as colours it needs
 * a page that defines them. A position that is not a finite number is a bug and throws InvariantError.
 */
export function figureSvg(drawing: FigureDrawing): string {
  const width = value("width", drawing.width);
  const height = value("height", drawing.height);
  const nodes = drawing.nodes
    .map(({ tag, attributes: list, text: words }, i) => {
      const where = `nodes[${i}] (${tag})`;
      invariant(TAGS.includes(tag), `figureSvg: ${where} is not a shape a figure can have`);
      const start = `<${tag}${attributes(where, { ...list })}`;
      return words === undefined ? `${start}/>` : `${start}>${text(words)}</${tag}>`;
    })
    .join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" role="img" aria-label="${text(drawing.label)}" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${nodes}</svg>`;
}
