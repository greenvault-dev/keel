// The stroke weights. A file of its own, so the drawing code and the glyph data both import it.

/** Stroke weights in grid units. A theme picks one; it changes nothing else about a glyph. */
export const ICON_STROKES = { light: 1.5, regular: 1.75, bold: 2.25 } as const;
export type IconStroke = keyof typeof ICON_STROKES;
