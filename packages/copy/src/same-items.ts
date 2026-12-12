// Item-by-item list equality, so the React provider can keep an inline array's identity across renders.

/** True when both lists hold the same items, by identity, in the same order. */
export function sameItems<T>(a: readonly T[], b: readonly T[]): boolean {
  return a === b || (a.length === b.length && a.every((x, i) => x === b[i]));
}
