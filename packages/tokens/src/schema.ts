// The boundary schema of token seeds. A colour is `#rrggbb` in either case and parses to canonical
// lowercase. Built from representable parts only, so z.toJSONSchema carries every rule into the JSON
// Schema agents write against; the lowercasing is an overwrite, which keeps the type and the pattern.
import { z } from "zod";
import type { Hex } from "./maths.ts";
import type { TokenSeeds } from "./resolve.ts";
import {
  COLOR_ROLES,
  DENSITIES,
  DURATION_SCALE_NAMES,
  ELEVATION_STYLES,
  FONT_WEIGHTS,
  RAMP_SYSTEMS,
} from "./vocabulary.ts";

export const HexSchema: z.ZodType<Hex> = z
  .templateLiteral(["#", z.string().regex(/^[0-9a-fA-F]{6}$/)], {
    error: "expected a #rrggbb colour",
  })
  .overwrite((hex) => `#${hex.slice(1).toLowerCase()}` as const);
const hue = z.number().min(0).max(360);
const HueSeedSchema = z.strictObject({ hue, chroma: z.number().min(0).max(0.4) });
const FontFaceSchema = z.strictObject({
  family: z.string().min(1),
  fallback: z.array(z.string().min(1)),
  native: z.string().min(1).exactOptional(),
});
const weight = z.literal(FONT_WEIGHTS);
const radius = z.number().min(0);
const pinSet = z.partialRecord(z.enum(COLOR_ROLES), HexSchema);
const opacity = z.number().min(0).max(1);

export const TokenSeedsSchema: z.ZodType<TokenSeeds> = z.strictObject({
  color: z.strictObject({
    system: z.enum(RAMP_SYSTEMS),
    neutral: HueSeedSchema,
    accent: HueSeedSchema,
    status: z.strictObject({ success: hue, warning: hue, danger: hue, info: hue }),
    series: z.int().min(0).max(16),
    pin: z
      .strictObject({ light: pinSet.exactOptional(), dark: pinSet.exactOptional() })
      .exactOptional(),
    scrimOpacity: z
      .strictObject({ light: opacity.exactOptional(), dark: opacity.exactOptional() })
      .exactOptional(),
  }),
  type: z.strictObject({
    text: FontFaceSchema,
    display: FontFaceSchema,
    mono: FontFaceSchema,
    base: z.number().min(8).max(32),
    ratio: z.number().gt(1).max(2),
    weights: z.strictObject({ body: weight, label: weight, title: weight }),
  }),
  shape: z.strictObject({
    control: radius,
    field: radius,
    row: radius,
    card: radius,
    surface: radius,
    concentric: z.boolean(),
  }),
  space: z.strictObject({ unit: z.literal([2, 4]), density: z.enum(DENSITIES) }),
  elevation: z.enum(ELEVATION_STYLES),
  duration: z.enum(DURATION_SCALE_NAMES),
});
