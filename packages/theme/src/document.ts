import { TIME_STYLES, type TimeStyle } from "@keel-kit/copy";
import { ICON_STROKES, type IconStroke } from "@keel-kit/icons";
import { defineFailures, type FailureOf, type Failures } from "@keel-kit/result";
import {
  CHART_SCHEMES,
  type ChartLines,
  type ChartScheme,
  DENSITIES,
  type Density,
  type Hex,
  MATERIAL_SURFACES,
  MATERIALS,
  type Material,
  type MaterialSurface,
  MODES,
  type Mode,
  type TokenSeeds,
} from "@keel-kit/tokens";
import { TokenSeedsSchema } from "@keel-kit/tokens/schema";
import { FORMS, type Form, RECIPE_SCHEMAS, type RecipeParams } from "@keel-kit/ui-contracts";
import { z } from "zod";

export const THEME_VERSION = 2;
export interface ThemeChart {
  readonly scheme: ChartScheme;
  readonly light: ChartLines;
  readonly dark: ChartLines;
}
export interface FormOverrides {
  readonly density?: Density;
  readonly textSize?: number;
}
export interface MaterialParams {
  readonly blur: number;
  readonly opacity: number;
}
export interface ThemeDocument<Id extends string = string> {
  readonly version: number;
  readonly id: Id;
  readonly label: string;
  readonly parent?: string;
  readonly note?: string;
  readonly defaultMode: Mode | "system";
  readonly brand?: {
    readonly name: string;
    readonly initial: string;
    readonly gradient?: readonly [Hex, Hex];
  };
  readonly chart?: ThemeChart;
  readonly tokens: TokenSeeds;
  readonly form: Readonly<Record<Form, FormOverrides>>;
  readonly material: {
    readonly surfaces: Readonly<Record<MaterialSurface, Material>>;
    readonly frost: MaterialParams;
  };
  readonly icons: { readonly stroke: IconStroke };
  readonly recipes: RecipeParams;
  readonly vocabulary: {
    readonly stateForm: "word" | "code";
    readonly labelCase: "sentence" | "upper";
    readonly factFace: "sans" | "mono";
    readonly timeStyle: TimeStyle;
  };
}
declare const checked: unique symbol;
export type Theme<Id extends string = string> = ThemeDocument<Id> & { readonly [checked]: true };

const text = z.string().regex(/\S/u);
const hex = z.templateLiteral(["#", z.string().regex(/^[0-9a-fA-F]{6}$/u)]);
const chartLines = z.tuple([hex, hex, hex]);
const form = z.strictObject({
  density: z.enum(DENSITIES).exactOptional(),
  textSize: z.number().min(8).max(32).exactOptional(),
});
export const ThemeDocumentSchema: z.ZodType<ThemeDocument> = z.strictObject({
  version: z.literal(THEME_VERSION),
  id: text,
  label: text,
  parent: text.exactOptional(),
  note: z.string().exactOptional(),
  defaultMode: z.enum([...MODES, "system"]),
  brand: z
    .strictObject({ name: text, initial: text, gradient: z.tuple([hex, hex]).exactOptional() })
    .exactOptional(),
  chart: z
    .strictObject({ scheme: z.enum(CHART_SCHEMES), light: chartLines, dark: chartLines })
    .exactOptional(),
  tokens: TokenSeedsSchema,
  form: z.record(z.enum(FORMS), form),
  material: z.strictObject({
    surfaces: z.record(z.enum(MATERIAL_SURFACES), z.enum(MATERIALS)),
    frost: z.strictObject({ blur: z.number().min(0), opacity: z.number().min(0).max(1) }),
  }),
  icons: z.strictObject({
    stroke: z.enum(
      Object.keys(ICON_STROKES).filter((key): key is IconStroke =>
        Object.hasOwn(ICON_STROKES, key),
      ),
    ),
  }),
  recipes: z.strictObject(RECIPE_SCHEMAS),
  vocabulary: z.strictObject({
    stateForm: z.enum(["word", "code"]),
    labelCase: z.enum(["sentence", "upper"]),
    factFace: z.enum(["sans", "mono"]),
    timeStyle: z.enum(TIME_STYLES),
  }),
});
export const THEME_JSON_SCHEMA: Readonly<Record<string, unknown>> =
  z.toJSONSchema(ThemeDocumentSchema);

const kinds = [
  "schema",
  "contrast",
  "material-legibility",
  "series-distance",
  "field-text-floor",
  "concentric",
  "inert",
] as const;
export type ThemeIssueKind = (typeof kinds)[number];
export interface ThemeIssue {
  kind: ThemeIssueKind;
  path: string;
  message: string;
  mode?: Mode;
  form?: Form;
  ratio?: number;
  min?: number;
}
const issue: z.ZodType<ThemeIssue> = z.object({
  kind: z.enum(kinds),
  path: z.string(),
  message: z.string(),
  mode: z.enum(MODES).exactOptional(),
  form: z.enum(FORMS).exactOptional(),
  ratio: z.number().exactOptional(),
  min: z.number().exactOptional(),
});
export const ThemeFailures: Failures<{
  invalid: { issues: ThemeIssue[] };
  "unknown-version": { version: number };
}> = defineFailures({
  invalid: z.object({ issues: z.array(issue) }),
  "unknown-version": z.object({ version: z.number() }),
});
export type ThemeFailure = FailureOf<typeof ThemeFailures>;
export interface Replacement {
  path: string;
  from: string;
  to: string | null;
}
export interface Parsed<Id extends string> {
  theme: Theme<Id>;
  issues: readonly ThemeIssue[];
  replaced: readonly Replacement[];
}
