// Helpers for the scripted fakes in these tests. Not a test file itself.
import { isInvariantError } from "@keel-kit/result";
import { expect } from "vitest";

/**
 * Rows typed as the caller's row type. A scripted fake stands in for the database, which returns
 * whatever the SQL selects; Queryable's row type is the caller's claim in production too.
 */
export function rowsOf<R>(values: readonly unknown[]): R[] {
  return values.filter((_v): _v is R => true);
}

/** Asserts that fn throws keel's InvariantError (a bug), checked by shape, not by instance. */
export function throwsInvariant(fn: () => unknown): void {
  let thrown: unknown;
  try {
    fn();
  } catch (e) {
    thrown = e;
  }
  expect(isInvariantError(thrown)).toBe(true);
}
