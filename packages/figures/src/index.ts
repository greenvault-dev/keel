// The root: a figure as a plain drawing, the paint it is drawn in, and the drawing as an SVG string.
export {
  type FigureDrawing,
  type FigureHit,
  type FigureNode,
  type FigureStyle,
  figureSvg,
} from "./drawing.ts";
export { type FigurePaint, type FigureTone, type Ink, tokenPaint, variablePaint } from "./paint.ts";
