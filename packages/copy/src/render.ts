// Reading and rendering message sources. Placeholders are `{name}`; rich slots are `<tag>text</tag>`,
// not nested. Arguments are filled in after the tags are split, so an argument can never open a slot.
import { InvariantError } from "@keel-kit/result/invariant";
import type { ArgValue, MessageSource, PluralCategory } from "./catalog.ts";
import { formatCount, pluralRules } from "./intl.ts";

/** A run of rendered text, or the text of one rich slot with its tag. */
export type RichSegment =
  | { readonly text: string }
  | { readonly tag: string; readonly text: string };

type Args = Readonly<Record<string, ArgValue>> | undefined;

/**
 * The record's own value for a key. Arguments and select values may arrive as data, so a name such as
 * `toString` must never reach a member inherited from `Object.prototype`.
 */
export function ownValue<V>(
  record: Readonly<Record<string, V>> | undefined,
  key: string,
): V | undefined {
  return record !== undefined && Object.hasOwn(record, key) ? record[key] : undefined;
}

const PLACEHOLDER = /\{([A-Za-z_][A-Za-z0-9_]*)\}/g;
const TAG = /<([A-Za-z][A-Za-z0-9-]*)>([^<>]*)<\/\1>/g;

/** The kind of a message source. */
export function kindOf(source: MessageSource): "text" | "plural" | "select" | "rich" {
  if (typeof source === "string") return "text";
  if ("plural" in source) return "plural";
  if ("select" in source) return "select";
  return "rich";
}

/** Every template string of a source: the text, each plural form, each select case. */
export function templatesOf(source: MessageSource): string[] {
  if (typeof source === "string") return [source];
  if ("plural" in source) return Object.values(source.forms);
  if ("select" in source) return Object.values(source.cases);
  return [source.rich];
}

/** The plural or select variable of a source, if it has one. */
export function variableOf(source: MessageSource): string | undefined {
  if (typeof source === "string") return undefined;
  if ("plural" in source) return source.plural;
  if ("select" in source) return source.select;
  return undefined;
}

/** The placeholder names of a template, in order, with repeats. */
export function placeholdersIn(text: string): string[] {
  return [...text.matchAll(PLACEHOLDER)].map((m) => m[1] ?? "");
}

/** True when a brace appears outside a `{name}` placeholder. */
export function hasStrayBrace(text: string): boolean {
  return /[{}]/.test(text.replace(PLACEHOLDER, ""));
}

/** The rich tags of a template, in order. */
export function tagsIn(text: string): string[] {
  return [...text.matchAll(TAG)].map((m) => m[1] ?? "");
}

/** True when a tag is unclosed, nested or stray once every well-formed slot is removed. */
export function hasStrayTag(text: string): boolean {
  return /<\/?[A-Za-z]/.test(text.replace(TAG, ""));
}

function template(source: MessageSource, args: Args, locale: string): string {
  if (typeof source === "string") return source;
  if ("rich" in source) return source.rich;
  if ("plural" in source) {
    const n = ownValue(args, source.plural);
    const category: PluralCategory =
      typeof n === "number" ? pluralRules(locale).select(n) : "other";
    return source.forms[category] ?? source.forms.other;
  }
  const value = ownValue(args, source.select);
  const chosen = typeof value === "string" ? ownValue(source.cases, value) : undefined;
  const fallback = chosen ?? ownValue(source.cases, "other");
  if (fallback === undefined)
    throw new InvariantError(
      `select "${source.select}" has no case "${String(value)}" and no "other" case`,
    );
  return fallback;
}

/** Fills placeholders; a number uses the locale's grouping, a missing argument stays as written. */
function fill(text: string, args: Args, locale: string): string {
  if (args === undefined) return text;
  return text.replace(PLACEHOLDER, (whole, name: string) => {
    const v = ownValue(args, name);
    if (v === undefined) return whole;
    return typeof v === "number" ? formatCount(locale, v) : v;
  });
}

/** The message as plain text; a rich slot keeps its text and loses its tag. */
export function renderText(source: MessageSource, args: Args, locale: string): string {
  const t = template(source, args, locale);
  return fill(kindOf(source) === "rich" ? t.replace(TAG, "$2") : t, args, locale);
}

/** The message as segments: one text segment, or for a rich message text runs and tagged slots. */
export function renderSegments(
  source: MessageSource,
  args: Args,
  locale: string,
): readonly RichSegment[] {
  const t = template(source, args, locale);
  if (kindOf(source) !== "rich") return [{ text: fill(t, args, locale) }];
  const out: RichSegment[] = [];
  let at = 0;
  const pushText = (raw: string): void => {
    if (raw === "") return;
    out.push({ text: fill(raw, args, locale) });
  };
  for (const m of t.matchAll(TAG)) {
    pushText(t.slice(at, m.index));
    out.push({ tag: m[1] ?? "", text: fill(m[2] ?? "", args, locale) });
    at = m.index + m[0].length;
  }
  pushText(t.slice(at));
  return out;
}
