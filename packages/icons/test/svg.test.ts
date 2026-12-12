import { icons as lucideIcons } from "lucide";
import { describe, expect, it } from "vitest";
import {
  BASE_ICON_IDS,
  BASE_ICONS,
  type BaseIconId,
  ICON_STROKES,
  type IconGlyph,
  type IconPaint,
  type IconStroke,
  iconDrawing,
  iconSvg,
} from "../src/index.ts";
import { fromLucide } from "../src/lucide.ts";

const ROOT =
  'xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" ' +
  'stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"';

/** Untyped code is trusted to pass a glyph or a stroke; the helper must fail loudly when it does not. */
const trustedAsGlyph = (_v: unknown): _v is IconGlyph => true;
const trustedAsStroke = (_v: unknown): _v is IconStroke => true;
const trustedAsId = (_v: unknown): _v is BaseIconId => true;
const trustedAsPaint = (_v: unknown): _v is IconPaint => true;
const trustedAsBoolean = (_v: unknown): _v is boolean => true;

/** A glyph as untyped code may pass it: parsed JSON, unchecked. */
function untyped(json: string): IconGlyph {
  const v: unknown = JSON.parse(json);
  if (!trustedAsGlyph(v)) throw new Error("unreachable");
  return v;
}

function untypedStroke(name: string): IconStroke {
  if (!trustedAsStroke(name)) throw new Error("unreachable");
  return name;
}

function untypedId(id: string): BaseIconId {
  if (!trustedAsId(id)) throw new Error("unreachable");
  return id;
}

function untypedPaint(v: unknown): IconPaint {
  if (!trustedAsPaint(v)) throw new Error("unreachable");
  return v;
}

function untypedBoolean(v: unknown): boolean {
  if (!trustedAsBoolean(v)) throw new Error("unreachable");
  return v;
}

const STROKES: readonly IconStroke[] = ["light", "regular", "bold"];

const dot: IconGlyph = { grid: 24, shapes: [{ circle: [12, 12, 3], fill: "current" }] };

describe("iconSvg", () => {
  it("draws a path-only glyph", () => {
    expect(iconSvg(BASE_ICONS.add, { stroke: "regular" })).toBe(
      `<svg ${ROOT}><path d="M12 5v14M5 12h14"/></svg>`,
    );
  });

  it("draws a circle", () => {
    expect(iconSvg(BASE_ICONS.clock, { stroke: "regular" })).toBe(
      `<svg ${ROOT}><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>`,
    );
  });

  it("fills a current shape with the colour and does not stroke it", () => {
    expect(iconSvg(BASE_ICONS.error, { stroke: "regular" })).toBe(
      `<svg ${ROOT}><circle cx="12" cy="12" r="9"/><path d="M12 7.5v5.5"/>` +
        '<circle cx="12" cy="16.6" r="1.2" fill="currentColor" stroke="none"/></svg>',
    );
  });

  it("writes the stroke weight, size, colour, class and title, and omits xmlns on request", () => {
    expect(
      iconSvg(dot, {
        stroke: "bold",
        size: "1em",
        color: "#0a7",
        className: "icon big",
        title: "Live",
        xmlns: false,
      }),
    ).toBe(
      '<svg width="1em" height="1em" viewBox="0 0 24 24" fill="none" stroke="#0a7" stroke-width="2.25" ' +
        'stroke-linecap="round" stroke-linejoin="round" class="icon big" role="img" aria-label="Live">' +
        '<title>Live</title><circle cx="12" cy="12" r="3" fill="#0a7" stroke="none"/></svg>',
    );
    expect(iconSvg(dot, { stroke: "light", size: 16 })).toContain(
      'width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"',
    );
  });

  it("escapes the title and class", () => {
    const svg = iconSvg(dot, {
      stroke: "regular",
      title: `<b a="1">&</b>`,
      className: `x" onload="y`,
    });
    expect(svg).toContain('aria-label="&lt;b a=&quot;1&quot;&gt;&amp;&lt;/b&gt;"');
    expect(svg).toContain("<title>&lt;b a=&quot;1&quot;&gt;&amp;&lt;/b&gt;</title>");
    expect(svg).toContain('class="x&quot; onload=&quot;y"');
    expect(svg).not.toContain('onload="');
  });

  const regular = { stroke: "regular" } as const;
  const glyphOf = (json: string) => () => iconSvg(untyped(json), regular);

  it.each<[string, () => unknown, string]>([
    [
      "a colour that is not a CSS colour",
      () => iconSvg(dot, { ...regular, color: 'red"' }),
      'icon: color must be a CSS colour: a hex colour, a keyword such as "currentColor", a colour function such as "rgb(0 0 0)", or a variable such as "var(--ui-color-accent)", but got "red\\""',
    ],
    [
      "a colour with markup",
      () => iconSvg(dot, { ...regular, color: "rgb(0,0,0)<" }),
      "color must be a CSS colour",
    ],
    [
      "a variable that breaks out",
      () => iconSvg(dot, { ...regular, color: 'var(--a)" x="' }),
      "color must be a CSS colour",
    ],
    [
      "a variable with a bad fallback",
      () => iconSvg(dot, { ...regular, color: "var(--a, url(x))" }),
      'got "var(--a, url(x))"',
    ],
    [
      "a size that is not positive",
      () => iconSvg(dot, { ...regular, size: 0 }),
      'size must be a number greater than 0 or a length such as "1em", but got 0',
    ],
    [
      "a size that is not a length",
      () => iconSvg(dot, { ...regular, size: "1em;x" }),
      'but got "1em;x"',
    ],
    [
      "a size that is not finite",
      () => iconSvg(dot, { ...regular, size: Number.NaN }),
      "but got NaN",
    ],
    [
      "an empty title",
      () => iconSvg(dot, { ...regular, title: "  " }),
      'title must be a name with text in it, or left out for a decorative icon, but got "  "',
    ],
    [
      "a control character",
      () => iconSvg(dot, { ...regular, title: "a\u0001" }),
      "title must be text without control characters",
    ],
    [
      "a lone surrogate",
      () => iconSvg(dot, { ...regular, title: "a\ud800" }),
      "title must be text without control characters or lone surrogates",
    ],
    [
      "an unknown stroke",
      () => iconSvg(dot, { stroke: untypedStroke("heavy") }),
      'stroke must be one of light, regular, bold, but got "heavy"',
    ],
    [
      "an inherited stroke name",
      () => iconSvg(dot, { stroke: untypedStroke("toString") }),
      'but got "toString"',
    ],
    [
      "a missing glyph",
      () => iconSvg(BASE_ICONS[untypedId("ad")], regular),
      "glyph must be an icon glyph (is the icon id spelled right?), but got undefined",
    ],
    [
      "missing options",
      () => iconDrawing(dot, untypedPaint(undefined)),
      "options must be an object with a stroke, but got undefined",
    ],
    [
      "a grid other than 24",
      glyphOf('{"grid":32,"shapes":[{"d":"M1 1h2"}]}'),
      "glyph.grid must be 24, but got 32",
    ],
    [
      "a glyph without shapes",
      glyphOf('{"grid":24,"shapes":[]}'),
      "glyph.shapes must be a list of at least one shape, but got an empty array",
    ],
    [
      "a shape that is null",
      glyphOf('{"grid":24,"shapes":[null]}'),
      "shapes[0] must be a path or a circle, but got null",
    ],
    [
      "a radius that is not a number",
      glyphOf('{"grid":24,"shapes":[{"circle":[12,12,"3"]}]}'),
      'shapes[0] radius must be a number greater than 0, but got "3"',
    ],
    [
      "an infinite centre",
      () => iconSvg({ grid: 24, shapes: [{ circle: [Number.POSITIVE_INFINITY, 12, 3] }] }, regular),
      "shapes[0] cx must be a finite number, but got Infinity",
    ],
    [
      "path data that does not parse",
      () => iconSvg({ grid: 24, shapes: [{ d: 'M1 1"/><script/>' }] }, regular),
      "shapes[0].d must be SVG path data that parses and draws",
    ],
    [
      "an unknown fill",
      glyphOf('{"grid":24,"shapes":[{"d":"M1 1h2","fill":"red"}]}'),
      'shapes[0].fill must be "none" or "current", but got "red"',
    ],
    [
      "a shape that is neither",
      glyphOf('{"grid":24,"shapes":[{"rect":[1,1,2,2]}]}'),
      "shapes[0] must be a path ({ d }) or a circle ({ circle: [cx, cy, r] }), but got an object",
    ],
    [
      "an xmlns that is not a boolean",
      () => iconSvg(dot, { ...regular, xmlns: untypedBoolean("no") }),
      'xmlns must be true or false, but got "no"',
    ],
  ])("throws one RangeError naming %s", (_, render, message) => {
    expect(render).toThrow(RangeError);
    expect(render).toThrow(message);
  });

  it("accepts the colour forms an image file or email uses", () => {
    for (const color of [
      "#fff",
      "#11223344",
      "red",
      "currentColor",
      "var(--ui-color-accent)",
      "var(--ui-color-accent, #0a7)",
      "var(--a, var(--b, rgb(0 0 0)))",
      "rgb(0 128 255 / 50%)",
      "oklch(0.7 0.1 200)",
    ]) {
      expect(iconSvg(dot, { stroke: "regular", color })).toContain(`stroke="${color}"`);
    }
  });

  it("is stable: the same glyph and options give the same string", () => {
    const options = { stroke: "regular", title: "Clock" } as const;
    expect(iconSvg(BASE_ICONS.clock, options)).toBe(iconSvg(BASE_ICONS.clock, { ...options }));
    expect(
      iconSvg({ grid: 24, shapes: [{ circle: [-0, 12, 3] }] }, { stroke: "regular" }),
    ).toContain('cx="0"');
  });

  it("names every stroke weight", () => {
    expect(STROKES.toSorted()).toEqual(Object.keys(ICON_STROKES).toSorted());
  });

  it("renders every base glyph and every converted lucide glyph at every weight", () => {
    const lucide = Object.values(lucideIcons).map((node) => fromLucide(node));
    const glyphs = [...BASE_ICON_IDS.map((id) => BASE_ICONS[id]), ...lucide];
    for (const stroke of STROKES) {
      for (const g of glyphs) {
        const svg = iconSvg(g, { stroke });
        expect(svg.match(/<(?:path|circle) /g)?.length).toBe(g.shapes.length);
      }
    }
  });
});

describe("iconDrawing", () => {
  it("is the attributes iconSvg writes, without the presentation options", () => {
    expect(iconDrawing(BASE_ICONS.info, { stroke: "regular" })).toEqual({
      attributes: [
        ["viewBox", "0 0 24 24"],
        ["fill", "none"],
        ["stroke", "currentColor"],
        ["stroke-width", "1.75"],
        ["stroke-linecap", "round"],
        ["stroke-linejoin", "round"],
      ],
      elements: [
        {
          tag: "circle",
          attributes: [
            ["cx", "12"],
            ["cy", "12"],
            ["r", "9"],
          ],
        },
        { tag: "path", attributes: [["d", "M12 11v5.5"]] },
        {
          tag: "circle",
          attributes: [
            ["cx", "12"],
            ["cy", "7.8"],
            ["r", "1.2"],
            ["fill", "currentColor"],
            ["stroke", "none"],
          ],
        },
      ],
    });
  });
});
