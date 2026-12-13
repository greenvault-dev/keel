// Freezes the package's exported tables at load, so a caller that sorts or extends one (CONTRACTS.row.states,
// RECIPE_VALUES.chip.selectedStyle) gets a TypeError instead of changing every other reader's closed set. Not
// exported: each module freezes its own tables. A list another package owns (tokens' text roles, motion's press
// kinds) is used as that package's own object; its owner freezes it.

/** Freezes a value and everything reachable from it through own properties, except `foreign`; returns it. */
export function deepFreeze<T>(value: T, foreign: readonly object[] = []): T {
  const seen = new WeakSet<object>(foreign);
  const walk = (v: unknown): void => {
    if ((typeof v !== "object" && typeof v !== "function") || v === null || seen.has(v)) return;
    seen.add(v);
    for (const key of Reflect.ownKeys(v)) {
      const d = Reflect.getOwnPropertyDescriptor(v, key);
      if (d !== undefined && "value" in d) walk(d.value);
    }
    Object.freeze(v);
  };
  walk(value);
  return value;
}

/** Freezes each table deeply. */
export function freezeAll(...tables: readonly unknown[]): void {
  for (const table of tables) deepFreeze(table);
}
