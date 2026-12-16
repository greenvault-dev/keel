// The root: colour maths, generators, vocabulary, resolution and projections. It imports no zod;
// the seeds schema is the ./schema subpath.
export {
  CONTRAST_FLOORS,
  type ColorRef,
  type ContrastFloor,
  type ContrastResult,
  contrastReport,
} from "./contrast.ts";
export {
  contrastRatio,
  deltaEOk,
  type Hex,
  legibleOn,
  type Oklch,
  over,
  parseHex,
  toHex,
  toOklch,
} from "./maths.ts";
export * from "./palette.ts";
export {
  type NativeShadowLayer,
  type NativeTextStyle,
  type NativeTokens,
  toCssVariables,
  toNativeTokens,
} from "./project.ts";
export {
  generateRamp,
  generateSeries,
  type HueSeed,
  type Ramp,
} from "./ramp.ts";
export {
  nestedRadius,
  PILL_RADIUS,
  resolveTokens,
  type ShadowLayer,
  type ShapeSeeds,
  type SizeTokens,
  type StatusColors,
  type StatusHues,
  type TextStyle,
  type TokenSeeds,
  type Tokens,
  type TypeSeeds,
} from "./resolve.ts";
export * from "./vocabulary.ts";
