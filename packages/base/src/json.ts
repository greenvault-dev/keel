// JSON values: the type, deep equality and a key-order-free text.

export type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
export type JsonObject = { [k: string]: Json };

/**
 * Deep equality of two JSON values; object key order does not matter. A key whose value is `undefined`
 * counts as absent, as it does in `JSON.stringify`. Arrays compare in order.
 */
export function jsonEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((x: unknown, i) => jsonEqual(x, b[i]));
  }
  const ka = Object.keys(a).filter((k) => Reflect.get(a, k) !== undefined);
  const kb = Object.keys(b).filter((k) => Reflect.get(b, k) !== undefined);
  if (ka.length !== kb.length) return false;
  return ka.every((k) => Object.hasOwn(b, k) && jsonEqual(Reflect.get(a, k), Reflect.get(b, k)));
}

/**
 * JSON text with object keys sorted at every depth (by UTF-16 code unit), so equal values give equal text
 * whatever their key order. Otherwise exactly JSON.stringify: `toJSON` is honoured, undefined fields and
 * functions are dropped, and the result is undefined when JSON.stringify's would be. A `__proto__` key stays
 * an own key and is written. `indent` is JSON.stringify's space argument.
 */
export function stableStringify(value: unknown, indent?: number): string | undefined {
  const text: string | undefined = JSON.stringify(
    value,
    (_key, v: unknown) => {
      if (typeof v !== "object" || v === null || Array.isArray(v)) return v;
      const sorted: Record<string, unknown> = {};
      for (const k of Object.keys(v).toSorted())
        Object.defineProperty(sorted, k, {
          value: Reflect.get(v, k),
          enumerable: true,
          writable: true,
          configurable: true,
        });
      return sorted;
    },
    indent,
  );
  return text;
}
