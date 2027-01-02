// The only thing a figure knows about a look: one flat object. It can be filled from Keel tokens or by hand.

import { invariant } from "@keel-kit/result/invariant";
import { type ChartLines, type Tokens, toCssVariables } from "@keel-kit/tokens";

/** A fixed colour, or a CSS variable that the page defines. */
export type Ink = `#${string}` | `var(--${string})`;

export type FigureTone = "success" | "warning" | "danger";

export interface FigurePaint {
  /** What the figure stands on. */
  readonly ground: Ink;
  readonly text: Ink;
  readonly muted: Ink;
  /** Axes and rules. */
  readonly line: Ink;
  /** A neutral fill, such as a silence. */
  readonly quiet: Ink;
  /** Three colours that are told apart on `ground`. Further groups are told apart by position and label. */
  readonly series: readonly [Ink, Ink, Ink];
  /** Status colours. They always come with a shape and a label. */
  readonly tone: Readonly<Record<FigureTone, Ink>>;
  /** A font family, as CSS or the native platform names it. */
  readonly font: string;
  /** Corner radius in px. */
  readonly radius: number;
}

/**
 * Fixed colours from one resolved token set, for files, mail, PDFs, images and phone apps. `lines` are the
 * theme's chart colours for the same mode: `resolveChartLines` in `@keel-kit/theme`.
 */
export function tokenPaint(tokens: Tokens, lines: ChartLines): FigurePaint {
  const font = toCssVariables(tokens)["--ui-font-text"];
  invariant(font !== undefined, "tokenPaint: the tokens have no text font");
  const { color, status } = tokens;
  return {
    ground: color["bg-raised"],
    text: color.fg,
    muted: color["fg-muted"],
    line: color.line,
    quiet: color["bg-inset"],
    series: lines,
    tone: {
      success: status.success.fg,
      warning: status.warning.fg,
      danger: status.danger.fg,
    },
    font,
    radius: tokens.radius.inline,
  };
}

/**
 * The same paint as the CSS variables that a Keel theme defines on the page, so one drawing follows the
 * reader's light or dark mode. The radius is a number and comes from the tokens.
 */
export function variablePaint(tokens: Pick<Tokens, "radius">): FigurePaint {
  return {
    ground: "var(--ui-color-bg-raised)",
    text: "var(--ui-color-fg)",
    muted: "var(--ui-color-fg-muted)",
    line: "var(--ui-color-line)",
    quiet: "var(--ui-color-bg-inset)",
    series: ["var(--ui-chart-1)", "var(--ui-chart-2)", "var(--ui-chart-3)"],
    tone: {
      success: "var(--ui-status-success-fg)",
      warning: "var(--ui-status-warning-fg)",
      danger: "var(--ui-status-danger-fg)",
    },
    font: "var(--ui-font-text)",
    radius: tokens.radius.inline,
  };
}
