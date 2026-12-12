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
  /**
   * A CSS colour; `currentColor` (the default) takes the colour of the surrounding text. A variable such
   * as `var(--ui-color-accent)`, with an optional colour fallback, resolves only inline in a page whose
   * CSS defines it.
   */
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

/** The grid every glyph is drawn on; a glyph with another grid is malformed. */
const GRID = 24;

const HEX = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const KEYWORD = /^[a-z]+$/i;
const FUNCTION = /^(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\([0-9a-z.,%/+\- ]*\)$/i;
const VAR = /^var\(\s*--[a-z0-9_-]+\s*(?:,\s*(.*?)\s*)?\)$/is;
const LENGTH = /^(?:\d+(?:\.\d+)?|\.\d+)(?:px|em|rem|%|pt)?$/;

/** A value as an error message shows it: strings quoted, numbers as written, anything else by kind. */
function shown(v: unknown): string {
  if (typeof v === "string") return JSON.stringify(v.length > 60 ? `${v.slice(0, 60)}…` : v);
  if (typeof v === "number" || typeof v === "boolean" || v === undefined || v === null) {
    return String(v);
  }
  if (Array.isArray(v)) return v.length === 0 ? "an empty array" : `an array of ${v.length}`;
  return typeof v === "object" ? "an object" : `a ${typeof v}`;
}

/** The one error every misuse throws: what was wrong, what it must be, and what it got. */
function bad(what: string, must: string, got: unknown): RangeError {
  return new RangeError(`icon: ${what} must be ${must}, but got ${shown(got)}`);
}

const isObject = (v: unknown): v is Readonly<Record<string, unknown>> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** A number as SVG writes it: shortest round-trip form, no negative zero. */
function num(n: unknown, what: string, positive = false): string {
  const ok = typeof n === "number" && Number.isFinite(n) && (!positive || n > 0);
  if (!ok) throw bad(what, positive ? "a number greater than 0" : "a finite number", n);
  return Object.is(n, -0) ? "0" : String(n);
}

/** Text as XML 1.0 allows it, escaped for an attribute or an element. */
function xmlText(s: unknown, what: string): string {
  if (typeof s !== "string") throw bad(what, "a string", s);
  let ok = s.isWellFormed();
  for (let k = 0; ok && k < s.length; k++) {
    const c = s.charCodeAt(k);
    ok = !((c < 0x20 && c !== 0x09 && c !== 0x0a && c !== 0x0d) || c === 0xfffe || c === 0xffff);
  }
  if (!ok) throw bad(what, "text without control characters or lone surrogates", s);
  return s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/** True for a hex colour, a keyword, a colour function, or a CSS variable whose fallback is one of these. */
function isColour(c: string): boolean {
  if (HEX.test(c) || KEYWORD.test(c) || FUNCTION.test(c)) return true;
  const v = VAR.exec(c);
  if (v === null) return false;
  const fallback = v[1];
  return fallback === undefined || isColour(fallback);
}

function colour(c: unknown): string {
  if (c === undefined) return "currentColor";
  if (typeof c === "string" && isColour(c)) return c;
  throw bad(
    "color",
    'a CSS colour: a hex colour, a keyword such as "currentColor", a colour function such as "rgb(0 0 0)", ' +
      'or a variable such as "var(--ui-color-accent)"',
    c,
  );
}

function size(s: unknown): string {
  if (s === undefined) return "24";
  if (typeof s === "number" && Number.isFinite(s) && s > 0) return num(s, "size");
  if (typeof s === "string" && LENGTH.test(s) && Number.parseFloat(s) > 0) return s;
  throw bad("size", 'a number greater than 0 or a length such as "1em"', s);
}

const isStroke = (v: unknown): v is IconStroke =>
  typeof v === "string" && Object.hasOwn(ICON_STROKES, v);

function strokeWidth(stroke: unknown): string {
  if (!isStroke(stroke)) {
    throw bad("stroke", `one of ${Object.keys(ICON_STROKES).join(", ")}`, stroke);
  }
  return num(ICON_STROKES[stroke], "stroke weight");
}

function element(shape: unknown, k: number, ink: string): IconSvgElement {
  const at = `shapes[${k}]`;
  if (!isObject(shape)) throw bad(at, "a path or a circle", shape);
  const { fill } = shape;
  if (fill !== undefined && fill !== "none" && fill !== "current") {
    throw bad(`${at}.fill`, '"none" or "current"', fill);
  }
  const filled: IconSvgAttribute[] =
    fill === "current"
      ? [
          ["fill", ink],
          ["stroke", "none"],
        ]
      : [];
  if ("d" in shape) {
    const { d } = shape;
    if (typeof d !== "string" || pathBounds(d) === null) {
      throw bad(`${at}.d`, "SVG path data that parses and draws", d);
    }
    return { tag: "path", attributes: [["d", xmlText(d, `${at}.d`)], ...filled] };
  }
  const { circle } = shape;
  if (!Array.isArray(circle) || circle.length !== 3) {
    throw bad(at, "a path ({ d }) or a circle ({ circle: [cx, cy, r] })", shape);
  }
  const [cx, cy, r]: readonly unknown[] = circle;
  return {
    tag: "circle",
    attributes: [
      ["cx", num(cx, `${at} cx`)],
      ["cy", num(cy, `${at} cy`)],
      ["r", num(r, `${at} radius`, true)],
      ...filled,
    ],
  };
}

/**
 * The drawing rule, owned here: the root has the 24 grid as its `viewBox`, no fill, and strokes every
 * shape in the colour with the stroke weight, round caps and round joins. A shape with `fill: "current"`
 * is filled with the colour and not stroked, so its size does not change with the weight. A glyph that
 * is not on the 24 grid or has no shapes, and a malformed shape or paint, throw RangeError.
 */
export function iconDrawing(glyph: IconGlyph, paint: IconPaint): IconDrawing {
  const g: unknown = glyph;
  const p: unknown = paint;
  if (!isObject(g)) throw bad("glyph", "an icon glyph (is the icon id spelled right?)", g);
  if (!isObject(p)) throw bad("options", "an object with a stroke", p);
  if (g.grid !== GRID) throw bad("glyph.grid", String(GRID), g.grid);
  if (!Array.isArray(g.shapes) || g.shapes.length === 0) {
    throw bad("glyph.shapes", "a list of at least one shape", g.shapes);
  }
  const ink = colour(p.color);
  const width = strokeWidth(p.stroke);
  const shapes: readonly unknown[] = g.shapes;
  return {
    attributes: [
      ["viewBox", `0 0 ${GRID} ${GRID}`],
      ["fill", "none"],
      ["stroke", ink],
      ["stroke-width", width],
      ["stroke-linecap", "round"],
      ["stroke-linejoin", "round"],
    ],
    elements: shapes.map((shape, k) => element(shape, k, ink)),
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
    throw bad("title", "a name with text in it, or left out for a decorative icon", options.title);
  }
  const xmlns: unknown = options.xmlns;
  if (xmlns !== undefined && typeof xmlns !== "boolean") throw bad("xmlns", "true or false", xmlns);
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
