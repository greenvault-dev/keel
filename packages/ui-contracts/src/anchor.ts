// Values primitives carry that are not words: an opaque reference to something on screen, and a data colour.

import { InvariantError } from "@keel-kit/result/invariant";
import { type Hex, parseHex } from "@keel-kit/tokens";

declare const anchorBrand: unique symbol;

/**
 * An opaque reference to an anchorable primitive on screen. Renderers make them (ui-web's useAnchor); a
 * Highlighter, a sheet's source and a popover's anchor take them. Only the renderer that made one reads it.
 */
export interface AnchorRef {
  readonly id: string;
  readonly [anchorBrand]: true;
}

/** An AnchorRef for an id the renderer chose; an empty id is a bug and throws InvariantError. */
export function anchorRef(id: string): AnchorRef {
  if (typeof id !== "string" || id === "")
    throw new InvariantError("anchorRef: an anchor id must be a non-empty string");
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the brand exists only in the type
  return Object.freeze({ id }) as unknown as AnchorRef;
}

/**
 * A colour that belongs to data, not to the theme (a project's colour, a category): an exact hex the data
 * carries, or the index of a series colour the theme generates.
 */
export type EntityColor = { readonly hex: Hex } | { readonly series: number };

/**
 * Narrows untrusted data to an EntityColor: the stored shape itself (`{ hex }` with a `#rrggbb` string, or
 * `{ series }` with a non-negative integer), a bare `#rrggbb` string or a bare series index. A hex is lowercased
 * by tokens' parseHex, so an EntityColor written as JSON reads back equal. Anything else is null: the caller
 * shows no colour.
 */
export function parseEntityColor(value: unknown): EntityColor | null {
  if (typeof value === "string") {
    const hex = parseHex(value);
    return hex === null ? null : { hex };
  }
  if (isSeries(value)) return { series: value };
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const keys = Object.keys(value);
  if (keys.length !== 1) return null;
  if (keys[0] === "hex") {
    const hex: unknown = Reflect.get(value, "hex");
    return typeof hex === "string" ? parseEntityColor(hex) : null;
  }
  if (keys[0] === "series") {
    const series: unknown = Reflect.get(value, "series");
    return isSeries(series) ? { series } : null;
  }
  return null;
}

function isSeries(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}
