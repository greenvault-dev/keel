// The root: figures as plain drawings, the paint they are drawn in, and a drawing as an SVG string.
export { checkPaint, type PaintIssue, type PaintReport } from "./check.ts";
export { type CurveGroup, type CurveLabels, type CurveOptions, shareCurve } from "./curve.ts";
export {
  type DifferenceLabels,
  type DifferenceRow,
  type DifferenceRowsOptions,
  differenceRows,
} from "./difference-rows.ts";
export {
  type FigureDrawing,
  type FigureHit,
  type FigureNode,
  type FigureStyle,
  figureSvg,
} from "./drawing.ts";
export type { FigureFrame } from "./frame.ts";
export {
  conversationOverview,
  type OverviewGroup,
  type OverviewLabels,
  type OverviewOptions,
} from "./overview.ts";
export { type FigurePaint, type FigureTone, type Ink, tokenPaint, variablePaint } from "./paint.ts";
export {
  type RateGroupsLabels,
  type RateGroupsOptions,
  type RateGroupsRow,
  rateGroups,
} from "./rate-groups.ts";
export { type RateRow, type RateRowLabels, type RateRowsOptions, rateRows } from "./rate-rows.ts";
export {
  type SpreadLabels,
  type SpreadRow,
  type SpreadRowsOptions,
  spreadRows,
} from "./spread-rows.ts";
export { conversationStrip, type StripLabels, type StripOptions } from "./strip.ts";
export { estimateText, type MeasureText } from "./text.ts";
export type { MarkLabels } from "./timeline.ts";
export { rateTrend, type TrendLabels, type TrendOptions, type TrendPeriod } from "./trend.ts";
export {
  type Loudness,
  type VoiceStripLabels,
  type VoiceStripOptions,
  voiceStrip,
} from "./voice-strip.ts";
