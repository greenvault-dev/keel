// The input checks the reducers share: a state and an event from an untyped caller (glue code, a recorded
// trace, data) are refused with InvariantError instead of failing later with a TypeError, or worse, being kept.
// Not exported from the package; each reducer calls these first.

import { InvariantError } from "@keel-kit/result/invariant";
import type { AnchorRef } from "./anchor.ts";

/** A value for an error message: a string quoted, so "false" does not read as the boolean false. */
export function shown(value: unknown): string {
  return typeof value === "number" ? String(value) : (JSON.stringify(value) ?? String(value));
}

/**
 * Throws unless the state and the event are objects and, for an event whose type is in `withId`, its `id` is a
 * non-empty string. An event of unknown type is left to the reducer's own switch.
 */
export function checkStep(
  reducer: string,
  s: unknown,
  e: unknown,
  withId: readonly string[],
): void {
  if (typeof s !== "object" || s === null)
    throw new InvariantError(`${reducer}: state ${String(s)} is not a state of this reducer`);
  if (typeof e !== "object" || e === null)
    throw new InvariantError(`${reducer}: event ${String(e)} is not an object with a type`);
  if (!withId.includes(String(Reflect.get(e, "type")))) return;
  const id: unknown = Reflect.get(e, "id");
  if (typeof id !== "string" || id.trim() === "")
    throw new InvariantError(
      `${reducer}: id ${JSON.stringify(id) ?? String(id)} is not a non-empty string`,
    );
}

/**
 * Throws unless a flag is a boolean, or absent when `optional`. A flag read from loose data ("false") would
 * otherwise count as true wherever it is tested for truth, and as false wherever it is compared with true.
 */
export function checkFlag(reducer: string, what: string, value: unknown, optional = true): void {
  if (value === undefined && optional) return;
  if (typeof value !== "boolean")
    throw new InvariantError(`${reducer}: ${what} ${shown(value)} is not a boolean`);
}

/** Throws unless the value is an AnchorRef (anchorRef(id)): an object with a non-empty string id. */
export function checkAnchor(
  reducer: string,
  what: string,
  value: unknown,
): asserts value is AnchorRef {
  const id: unknown =
    typeof value === "object" && value !== null ? Reflect.get(value, "id") : undefined;
  if (typeof id !== "string" || id === "")
    throw new InvariantError(
      `${reducer}: ${what} ${shown(value)} is not an AnchorRef; make one with anchorRef(id)`,
    );
}

/** Throws unless a counter in a state is an integer of 0 or more. */
export function checkCount(reducer: string, what: string, value: unknown): void {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0)
    throw new InvariantError(
      `${reducer}: state ${what} ${shown(value)} is not an integer of 0 or more; start from the reducer's empty state`,
    );
}

/** Throws unless a state field is null or an object. */
export function checkSlot(reducer: string, what: string, value: unknown): void {
  if (value !== null && (typeof value !== "object" || Array.isArray(value)))
    throw new InvariantError(
      `${reducer}: state ${what} ${shown(value)} is neither null nor an object; start from the reducer's empty state`,
    );
}
