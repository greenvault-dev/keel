import { InvariantError } from "@keel-kit/result/invariant";

/** The sheet a report prints on. */
export interface Paper {
  readonly format: "A4" | "Letter";
  readonly landscape?: boolean;
}

const SHEETS_MM = { A4: [210, 297], Letter: [215.9, 279.4] } as const;
const SIDE_MARGIN_MM = 25;
const TOP_MARGIN_MM = 20;
const BOTTOM_MARGIN_MM = 22;
const CSS_PX_PER_MM = 96 / 25.4;

function sheetMm({ format }: Paper): readonly [short: number, long: number] {
  if (!Object.hasOwn(SHEETS_MM, format))
    throw new InvariantError(`Paper is A4 or Letter, but got ${format}.`);
  return SHEETS_MM[format];
}

/** The width of the text column on paper in CSS pixels. Draw a figure's paper version at this width. */
export function paperWidth(paper: Paper): number {
  const [short, long] = sheetMm(paper);
  const sheet = paper.landscape === true ? long : short;
  return Math.floor((sheet - 2 * SIDE_MARGIN_MM) * CSS_PX_PER_MM);
}

/** The height of the text area on paper in CSS pixels: what a figure, or a section kept whole, can take up. */
export function paperHeight(paper: Paper): number {
  const [short, long] = sheetMm(paper);
  const sheet = paper.landscape === true ? short : long;
  return Math.floor((sheet - TOP_MARGIN_MM - BOTTOM_MARGIN_MM) * CSS_PX_PER_MM);
}

function cssString(text: string): string {
  return `"${text.replace(/[\p{Cc}"\\<]/gu, (c) => `\\${c.codePointAt(0)?.toString(16)} `)}"`;
}

/** The page box: size, margins, the running title and the page number. */
export function pageCss(paper: Paper, runningTitle: string): string {
  sheetMm(paper);
  const box = "font:8pt var(--ui-font-text,sans-serif);color:#555";
  return (
    `@page{size:${paper.format}${paper.landscape === true ? " landscape" : ""};margin:${TOP_MARGIN_MM}mm ${SIDE_MARGIN_MM}mm ${BOTTOM_MARGIN_MM}mm;` +
    `@bottom-left{content:${cssString(runningTitle)};${box}}` +
    `@bottom-right{content:counter(page) " / " counter(pages);${box}}}`
  );
}
