// The Intl objects copy uses, built once per locale. Messages and the Formatter share them, so a number
// reads the same in a sentence and in a count.

const plurals = new Map<string, Intl.PluralRules>();
const numbers = new Map<string, Intl.NumberFormat>();

function cached<V>(map: Map<string, V>, locale: string, make: () => V): V {
  const hit = map.get(locale);
  if (hit !== undefined) return hit;
  const made = make();
  map.set(locale, made);
  return made;
}

/** The cardinal plural rules of a locale. */
export function pluralRules(locale: string): Intl.PluralRules {
  return cached(plurals, locale, () => new Intl.PluralRules(locale));
}

/** A number in the locale's digits and grouping: `1,234.5` in en, `1.234,5` in de. */
export function formatCount(locale: string, n: number): string {
  return cached(numbers, locale, () => new Intl.NumberFormat(locale)).format(n);
}
