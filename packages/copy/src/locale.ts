// Locale tags, the person's stored choice and explicit negotiation. A locale is matched once, to one
// supported tag; nothing falls back message by message.
import { z } from "zod";

/** The canonical form of a tag (`en-US`, not `en-us`), or undefined when it is no BCP 47 tag. */
export function canonicalLocale(tag: string): string | undefined {
  try {
    return Intl.getCanonicalLocales(tag)[0];
  } catch {
    return undefined;
  }
}

/** True when the tag is a BCP 47 tag already written in canonical form. */
export function isCanonicalLocale(tag: string): boolean {
  return canonicalLocale(tag) === tag;
}

function language(tag: string): string {
  return tag.split("-")[0] ?? tag;
}

/** The tag with its last subtag removed: `de-CH` to `de`; undefined for a bare language. */
function parent(tag: string): string | undefined {
  const cut = tag.lastIndexOf("-");
  if (cut <= 0) return undefined;
  // A single-letter subtag (an extension or private-use marker) goes with the one after it.
  const stem = tag.slice(0, cut);
  const last = stem.lastIndexOf("-");
  return last > 0 && stem.length - last === 2 ? stem.slice(0, last) : stem;
}

/**
 * Picks one supported locale for the requested tags, in the person's order of preference. For each
 * requested tag, in turn: an exact match (ignoring case), then the tag with subtags removed from the
 * end (`de-CH` matches `de`), then the first supported tag of the same language (`de` matches `de-AT`).
 * The first requested tag that matches anything wins; when none does, the result is `defaultLocale`.
 * Tags that are not BCP 47 are skipped.
 */
export function negotiateLocale(
  requested: readonly string[],
  supported: readonly string[],
  defaultLocale: string,
): string {
  const byCanonical = new Map<string, string>();
  for (const s of supported) {
    const c = canonicalLocale(s);
    if (c !== undefined && !byCanonical.has(c.toLowerCase())) byCanonical.set(c.toLowerCase(), s);
  }
  for (const raw of requested) {
    const c = canonicalLocale(raw);
    if (c === undefined) continue;
    for (let tag: string | undefined = c; tag !== undefined; tag = parent(tag)) {
      const hit = byCanonical.get(tag.toLowerCase());
      if (hit !== undefined) return hit;
    }
    const lang = language(c).toLowerCase();
    for (const [key, s] of byCanonical) if (language(key) === lang) return s;
  }
  return defaultLocale;
}

/** The person's choice: a locale tag, or "system" to follow the platform's languages. */
export interface LocaleChoice {
  readonly locale: string;
}

/** Parses a stored choice. A store reading from storage parses with this. */
export const localeChoiceSchema: z.ZodType<LocaleChoice> = z.object({
  locale: z.string().refine((s) => s === "system" || isCanonicalLocale(s), {
    message: 'a canonical locale tag or "system"',
  }),
});

/** Where the choice persists. `load` answers null while nothing is stored. */
export interface LocaleStore {
  load(): Promise<LocaleChoice | null>;
  save(c: LocaleChoice): Promise<void>;
}
