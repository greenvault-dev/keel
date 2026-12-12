import { icons as lucideIcons } from "lucide";
import { describe, expect, it } from "vitest";
import {
  BASE_ICON_IDS,
  BASE_ICONS,
  ICON_STROKES,
  type IconGlyph,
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

  it.each<[string, () => string]>([
    ["a colour that is not a CSS colour", () => iconSvg(dot, { stroke: "regular", color: 'red"' })],
    ["a colour with markup", () => iconSvg(dot, { stroke: "regular", color: "rgb(0,0,0)<" })],
    ["a size that is not positive", () => iconSvg(dot, { stroke: "regular", size: 0 })],
    ["a size that is not a length", () => iconSvg(dot, { stroke: "regular", size: "1em;x" })],
    ["a size that is not finite", () => iconSvg(dot, { stroke: "regular", size: Number.NaN })],
    ["an empty title", () => iconSvg(dot, { stroke: "regular", title: "  " })],
    ["a control character", () => iconSvg(dot, { stroke: "regular", title: "a\u0001" })],
    ["a lone surrogate", () => iconSvg(dot, { stroke: "regular", title: "a\ud800" })],
    ["an unknown stroke", () => iconSvg(dot, { stroke: untypedStroke("heavy") })],
    ["an inherited stroke name", () => iconSvg(dot, { stroke: untypedStroke("toString") })],
    [
      "a radius that is not a number",
      () =>
        iconSvg(untyped('{"grid":24,"shapes":[{"circle":[12,12,"3"]}]}'), { stroke: "regular" }),
    ],
    [
      "an infinite centre",
      () =>
        iconSvg(
          { grid: 24, shapes: [{ circle: [Number.POSITIVE_INFINITY, 12, 3] }] },
          {
            stroke: "regular",
          },
        ),
    ],
    [
      "path data that does not parse",
      () => iconSvg({ grid: 24, shapes: [{ d: 'M1 1"/><script/>' }] }, { stroke: "regular" }),
    ],
    [
      "an unknown fill",
      () =>
        iconSvg(untyped('{"grid":24,"shapes":[{"d":"M1 1h2","fill":"red"}]}'), {
          stroke: "regular",
        }),
    ],
    [
      "a shape that is neither",
      () => iconSvg(untyped('{"grid":24,"shapes":[{"rect":[1,1,2,2]}]}'), { stroke: "regular" }),
    ],
  ])("throws RangeError on %s", (_, render) => {
    expect(render).toThrow(RangeError);
  });

  it("accepts the colour forms an image file or email uses", () => {
    for (const color of [
      "#fff",
      "#11223344",
      "red",
      "currentColor",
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
