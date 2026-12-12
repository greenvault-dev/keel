// How a glyph becomes SVG. iconDrawing owns the drawing rule as attributes, which the renderers read;
// iconSvg writes those attributes as one string for every place without a renderer.
import type { IconGlyph } from "./index.ts";
import { pathBounds } from "./path.ts";
import { ICON_STROKES, type IconStroke } from "./stroke.ts";

/** One SVG attribute, named as SVG names it (`stroke-width`, not `strokeWidth`). */
export type IconSvgAttribute = readonly [name: string, value: string];

/** One drawn shape of a glyph: an SVG element and its attributes, in a fixed order. */
export interface IconSvgElement {
  readonly tag: "path" | "circle";
  readonly attributes: readonly IconSvgAttribute[];
}

/** A glyph as SVG: the attributes of the root `<svg>` and one element per shape. */
export interface IconDrawing {
  readonly attributes: readonly IconSvgAttribute[];
  readonly elements: readonly IconSvgElement[];
}

/** What a theme or a caller picks: the stroke weight and, outside CSS, an explicit colour. */
export interface IconPaint {
  readonly stroke: IconStroke;
  /** A CSS colour; `currentColor` (the default) takes the colour of the surrounding text. */
  readonly color?: string;
}

/** The options of iconSvg. */
export interface IconSvgOptions extends IconPaint {
  /** Width and height: a number of pixels, or a length such as `"1em"`. Default 24. */
  readonly size?: number | string;
  /** The icon's accessible name. Without one the icon is decorative and hidden from assistive technology. */
  readonly title?: string;
  /** A `class` attribute for the root element. */
  readonly className?: string;
  /** Writes `xmlns`, which a standalone file or a data URL needs. Default true; inline SVG may omit it. */
  readonly xmlns?: boolean;
}

const SVG_NS = "http://www.w3.org/2000/svg";

const HEX = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const KEYWORD = /^[a-z]+$/i;
const FUNCTION = /^(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\([0-9a-z.,%/+\- ]*\)$/i;
const LENGTH = /^(?:\d+(?:\.\d+)?|\.\d+)(?:px|em|rem|%|pt)?$/;

/** A number as SVG writes it: shortest round-trip form, no negative zero. A non-finite number is a bug. */
function num(n: unknown, what: string, min = -Infinity): string {
  if (typeof n !== "number" || !Number.isFinite(n) || n <= min) {
    const bound = min === -Infinity ? "finite" : `finite and above ${min}`;
    throw new RangeError(`icon: ${what} must be a ${bound} number, got ${JSON.stringify(n)}`);
  }
  return Object.is(n, -0) ? "0" : String(n);
}

const positive = (n: unknown, what: string): string => num(n, what, 0);

/** Text as XML 1.0 allows it: control characters other than tab and line breaks, and lone surrogates, are rejected. */
function xmlText(s: string, what: string): string {
  let ok = s.isWellFormed();
  for (let k = 0; ok && k < s.length; k++) {
    const c = s.charCodeAt(k);
    ok = !((c < 0x20 && c !== 0x09 && c !== 0x0a && c !== 0x0d) || c === 0xfffe || c === 0xffff);
  }
  if (!ok) throw new RangeError(`icon: ${what} holds a character XML does not allow`);
  return s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function colour(c: string | undefined): string {
  if (c === undefined) return "currentColor";
  if (HEX.test(c) || KEYWORD.test(c) || FUNCTION.test(c)) return c;
  throw new RangeError(`icon: color must be a CSS colour (hex, a keyword or a colour function)`);
}

function size(s: number | string | undefined): string {
  if (s === undefined) return "24";
  if (typeof s === "number") return positive(s, "size");
  if (LENGTH.test(s) && Number.parseFloat(s) > 0) return s;
  throw new RangeError(`icon: size must be a positive number or length such as "1em"`);
}

function strokeWidth(stroke: IconStroke): string {
  if (!Object.hasOwn(ICON_STROKES, stroke)) {
    throw new RangeError(`icon: stroke must be one of ${Object.keys(ICON_STROKES).join(", ")}`);
  }
  return num(ICON_STROKES[stroke], "stroke weight");
}

/**
 * The drawing rule, owned here: the root has the glyph's grid as its `viewBox`, no fill, and strokes
 * every shape in the colour with the stroke weight, round caps and round joins. A shape with
 * `fill: "current"` is filled with the colour and not stroked, so its size does not change with the
 * weight. Throws RangeError on a malformed glyph: a number that is not finite, a radius or grid that is
 * not positive, a path that does not parse, or an unknown fill.
 */
export function iconDrawing(glyph: IconGlyph, paint: IconPaint): IconDrawing {
  const ink = colour(paint.color);
  const grid = positive(glyph.grid, "grid");
  const elements = glyph.shapes.map((shape, k): IconSvgElement => {
    const fill: unknown = shape.fill;
    if (fill !== undefined && fill !== "none" && fill !== "current") {
      throw new RangeError(`icon: shape ${k} has an unknown fill ${JSON.stringify(fill)}`);
    }
    const filled: IconSvgAttribute[] =
      fill === "current"
        ? [
            ["fill", ink],
            ["stroke", "none"],
          ]
        : [];
    if ("d" in shape) {
      if (typeof shape.d !== "string" || pathBounds(shape.d) === null) {
        throw new RangeError(`icon: shape ${k} has path data that does not parse`);
      }
      return { tag: "path", attributes: [["d", xmlText(shape.d, "path data")], ...filled] };
    }
    const c: unknown = (shape as { readonly circle?: unknown }).circle;
    if (!Array.isArray(c) || c.length !== 3) {
      throw new RangeError(`icon: shape ${k} is neither a path nor a circle`);
    }
    const [cx, cy, r] = c as readonly unknown[];
    return {
      tag: "circle",
      attributes: [
        ["cx", num(cx, "cx")],
        ["cy", num(cy, "cy")],
        ["r", positive(r, "radius")],
        ...filled,
      ],
    };
  });
  return {
    attributes: [
      ["viewBox", `0 0 ${grid} ${grid}`],
      ["fill", "none"],
      ["stroke", ink],
      ["stroke-width", strokeWidth(paint.stroke)],
      ["stroke-linecap", "round"],
      ["stroke-linejoin", "round"],
    ],
    elements,
  };
}

const attrs = (list: readonly IconSvgAttribute[]): string =>
  list.map(([name, value]) => ` ${name}="${value}"`).join("");

/**
 * A glyph as one SVG string, for places without a renderer: an image file, a data URL, an email, a
 * server-rendered page, a snapshot. Pure and deterministic: attributes are always written in the same
 * order and numbers in their shortest form. Throws RangeError on a malformed glyph or option.
 */
export function iconSvg(glyph: IconGlyph, options: IconSvgOptions): string {
  const drawing = iconDrawing(glyph, options);
  const side = size(options.size);
  const title = options.title === undefined ? undefined : xmlText(options.title, "title");
  if (title?.trim() === "") {
    throw new RangeError("icon: title must not be empty; omit it for a decorative icon");
  }
  const root: IconSvgAttribute[] = [
    ...(options.xmlns === false ? [] : [["xmlns", SVG_NS] as const]),
    ["width", side],
    ["height", side],
    ...drawing.attributes,
    ...(options.className === undefined
      ? []
      : [["class", xmlText(options.className, "className")] as const]),
    ...(title === undefined
      ? [["aria-hidden", "true"] as const]
      : [["role", "img"] as const, ["aria-label", title] as const]),
  ];
  const body = drawing.elements.map((e) => `<${e.tag}${attrs(e.attributes)}/>`).join("");
  const heading = title === undefined ? "" : `<title>${title}</title>`;
  return `<svg${attrs(root)}>${heading}${body}</svg>`;
}
