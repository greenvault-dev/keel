// The runtime: one locale, every registered namespace and pack, checked once when it is created. After
// that a lookup cannot fail for an expected reason; a key or namespace the runtime does not hold is a bug.
import {
  defineFailures,
  err,
  type FailureOf,
  type Failures,
  ok,
  type Result,
} from "@keel-kit/result";
import { InvariantError } from "@keel-kit/result/invariant";
import { z } from "zod";
import {
  type ArgsTuple,
  type ArgValue,
  type Catalog,
  type CopyNamespace,
  isMessageRef,
  type Label,
  type MessageSource,
  type TranslationPack,
} from "./catalog.ts";
import { contentProblems, fitsCatalog, fitsContent, packMessageProblems } from "./check.ts";
import { canonicalLocale, isCanonicalLocale } from "./locale.ts";
import { ownValue, type RichSegment, renderSegments, renderText } from "./render.ts";

export const CopyFailures: Failures<{
  missing_locale: {};
  missing_namespace: {};
  invalid_pack: { ns: string; locale: string; keys: string[] };
}> = defineFailures({
  missing_locale: z.object({}),
  missing_namespace: z.object({}),
  invalid_pack: z.object({ ns: z.string(), locale: z.string(), keys: z.array(z.string()) }),
});
export type CopyFailure = FailureOf<typeof CopyFailures>;

/** One namespace bound to the runtime's locale. */
export interface Copy<C extends Catalog, T = never> {
  readonly locale: string;
  t<K extends keyof C & string>(key: K, ...a: ArgsTuple<C[K]>): string;
  rich<K extends keyof C & string>(key: K, ...a: ArgsTuple<C[K]>): readonly RichSegment[];
  /** The namespace's content in this locale. Calling it on a namespace without content is a bug. */
  content(): T;
}

/** Every registered namespace in one locale. */
export interface CopyRuntime {
  readonly locale: string;
  bind<C extends Catalog, T>(ns: CopyNamespace<string, C, T>): Copy<C, T>;
  /** A label as plain text: a message rendered, or data as it is. */
  text(l: Label): string;
  /** A label as segments: rich slots tagged, everything else one text segment. */
  segments(l: Label): readonly RichSegment[];
}

export interface CopyRuntimeOptions {
  readonly namespaces: readonly CopyNamespace[];
  readonly packs?: readonly TranslationPack[] | undefined;
  /** A canonical BCP 47 tag; matching is exact, so `EN` or `en-us` is served by no namespace. */
  readonly locale: string;
}

/** The base locale's content, against which every other locale's content is checked. */
export function referenceContent<T>(ns: CopyNamespace<string, Catalog, T>): T | undefined {
  const content = ns.content;
  if (content === undefined) return undefined;
  return content[ns.baseLocale] ?? Object.values(content)[0];
}

/**
 * The locales one namespace serves with the given packs: the base locale, its translations and the
 * locales of its packs, in that order. A built-in translation that misses a key, adds one or changes a
 * message's shape is not served, so a locale is either complete or absent. A namespace with content
 * serves a locale only with content for it.
 */
export function namespaceLocales(
  ns: CopyNamespace,
  packs: readonly TranslationPack[] = [],
): readonly string[] {
  const own = packs.filter((p) => p.ns === ns.id);
  const builtIn = Object.entries(ns.translations)
    .filter(([, messages]) => fitsCatalog(ns, messages))
    .map(([locale]) => locale);
  const all = [ns.baseLocale, ...builtIn, ...own.map((p) => p.locale)];
  const unique = [...new Set(all)];
  if (ns.content === undefined) return unique;
  const content = ns.content;
  return unique.filter(
    (l) => content[l] !== undefined || own.some((p) => p.locale === l && p.content !== undefined),
  );
}

/** The locales every namespace serves, in the first namespace's order. */
export function supportedLocales(
  ns: readonly CopyNamespace[],
  packs?: readonly TranslationPack[],
): readonly string[] {
  const [first, ...rest] = ns;
  if (first === undefined) return [];
  const others = rest.map((n) => new Set(namespaceLocales(n, packs)));
  return namespaceLocales(first, packs).filter((l) => others.every((s) => s.has(l)));
}

interface Entry {
  readonly ns: CopyNamespace;
  readonly messages: Catalog;
  readonly content: unknown;
}

function isArgs(v: unknown): v is Readonly<Record<string, ArgValue>> {
  return typeof v === "object" && v !== null;
}

/** Checks one pack against its namespace; a failure names the offending keys or content paths. */
export function checkPack(
  ns: CopyNamespace | undefined,
  pack: TranslationPack,
): Result<void, CopyFailure> {
  if (ns === undefined)
    return err(
      CopyFailures.make(
        "missing_namespace",
        `a pack for "${pack.locale}" names the namespace "${pack.ns}", which is not registered`,
      ),
    );
  const invalid = (keys: string[]): Result<void, CopyFailure> =>
    err(
      CopyFailures.make(
        "invalid_pack",
        `the ${pack.locale} pack of "${pack.ns}" does not fit its catalog: ${keys.join(", ")}`,
        { ns: pack.ns, locale: pack.locale, keys },
      ),
    );
  if (!isCanonicalLocale(pack.locale)) return invalid(["(locale)"]);
  const keys = packMessageProblems(ns, pack.messages);
  if (keys.length > 0) return invalid(keys);
  if (pack.content === undefined) return ok();
  if (ns.content === undefined) return invalid(["content"]);
  const paths = contentProblems(referenceContent(ns), pack.content);
  return paths.length > 0 ? invalid(paths) : ok();
}

/**
 * Builds the runtime for one locale. Every pack must name a registered namespace (`missing_namespace`)
 * and fit its catalog and content (`invalid_pack`); every namespace must serve the locale
 * (`missing_locale`), and a built-in translation that does not fit the catalog serves nothing. A pack
 * replaces a namespace's built-in messages for its locale. Two namespaces with one id, or two packs for
 * one namespace and locale, are a bug.
 */
export function createCopyRuntime(o: CopyRuntimeOptions): Result<CopyRuntime, CopyFailure> {
  const byId = new Map<string, CopyNamespace>();
  for (const ns of o.namespaces) {
    const seen = byId.get(ns.id);
    if (seen !== undefined && seen !== ns)
      throw new InvariantError(`two namespaces share the id "${ns.id}"`);
    byId.set(ns.id, ns);
  }
  const packs = o.packs ?? [];
  const packFor = new Map<string, TranslationPack>();
  for (const pack of packs) {
    const checked = checkPack(byId.get(pack.ns), pack);
    if (!checked.ok) return checked;
    const slot = `${pack.ns}\u0000${pack.locale}`;
    if (packFor.has(slot))
      throw new InvariantError(`two packs translate "${pack.ns}" into ${pack.locale}`);
    packFor.set(slot, pack);
  }
  const locale = o.locale;
  const entries = new Map<string, Entry>();
  for (const ns of byId.values()) {
    if (!namespaceLocales(ns, packs).includes(locale))
      return err(CopyFailures.make("missing_locale", missingLocaleMessage(ns, locale)));
    const pack = packFor.get(`${ns.id}\u0000${locale}`);
    const messages = pickMessages(ns, pack, locale);
    const content =
      pack?.content !== undefined && fitsContent(referenceContent(ns), pack.content)
        ? pack.content
        : ns.content?.[locale];
    entries.set(ns.id, { ns, messages, content });
  }
  return ok(runtimeOver(locale, entries));
}

function missingLocaleMessage(ns: CopyNamespace, locale: string): string {
  const canonical = canonicalLocale(locale);
  if (canonical === undefined) return `"${locale}" is not a BCP 47 locale tag`;
  if (canonical !== locale)
    return `"${locale}" is not a canonical locale tag and matches no namespace exactly; write "${canonical}"`;
  const translation = ownValue(ns.translations, locale);
  const keys = translation === undefined ? [] : packMessageProblems(ns, translation);
  return keys.length > 0
    ? `the ${locale} translation of "${ns.id}" does not fit its catalog: ${keys.join(", ")}`
    : `the namespace "${ns.id}" has no ${locale} messages`;
}

function pickMessages(
  ns: CopyNamespace,
  pack: TranslationPack | undefined,
  locale: string,
): Catalog {
  if (pack !== undefined && fitsCatalog(ns, pack.messages)) return pack.messages;
  if (locale === ns.baseLocale) return ns.messages;
  const translation = ownValue(ns.translations, locale);
  if (translation === undefined)
    throw new InvariantError(`"${ns.id}" lost its ${locale} messages after the locale check`);
  return translation;
}

function runtimeOver(locale: string, entries: ReadonlyMap<string, Entry>): CopyRuntime {
  const entryOf = (id: string): Entry => {
    const entry = entries.get(id);
    if (entry === undefined) throw new InvariantError(`the namespace "${id}" is not registered`);
    return entry;
  };
  const sourceOf = (entry: Entry, key: string): MessageSource => {
    const source = ownValue(entry.messages, key);
    if (source === undefined)
      throw new InvariantError(`the namespace "${entry.ns.id}" has no message "${key}"`);
    return source;
  };
  return {
    locale,
    bind<C extends Catalog, T>(ns: CopyNamespace<string, C, T>): Copy<C, T> {
      const entry = entryOf(ns.id);
      if (entry.ns !== ns)
        throw new InvariantError(`bind got another namespace object with the id "${ns.id}"`);
      const reference = referenceContent(ns);
      const content = entry.content;
      const typed: { readonly value: T } | undefined =
        reference !== undefined && fitsContent(reference, content) ? { value: content } : undefined;
      const copy: Copy<C, T> = {
        locale,
        t: (key: string, ...a: readonly unknown[]): string =>
          renderText(sourceOf(entry, key), argsOf(a), locale),
        rich: (key: string, ...a: readonly unknown[]): readonly RichSegment[] =>
          renderSegments(sourceOf(entry, key), argsOf(a), locale),
        content(): T {
          if (typed === undefined)
            throw new InvariantError(`the namespace "${ns.id}" has no content`);
          return typed.value;
        },
      };
      return copy;
    },
    text(l: Label): string {
      if (!isMessageRef(l)) return l.data;
      return renderText(sourceOf(entryOf(l.ns), l.key), l.args, locale);
    },
    segments(l: Label): readonly RichSegment[] {
      if (!isMessageRef(l)) return [{ text: l.data }];
      return renderSegments(sourceOf(entryOf(l.ns), l.key), l.args, locale);
    },
  };
}

function argsOf(a: readonly unknown[]): Readonly<Record<string, ArgValue>> | undefined {
  const [first] = a;
  return isArgs(first) ? first : undefined;
}
