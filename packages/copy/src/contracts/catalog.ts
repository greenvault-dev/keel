// The catalog contract: every namespace, with its built-in translations and the app's packs, is
// complete and consistent in every locale. A failing case lists every problem it found, one line each.
import { type Contract, defineContract } from "@keel-kit/contract-kit";
import type { ArgValue, CopyNamespace, MessageSource, TranslationPack } from "../catalog.ts";
import { contentProblems, contentStrings, packMessageProblems } from "../check.ts";
import { pluralRules } from "../intl.ts";
import {
  hasStrayBrace,
  hasStrayTag,
  kindOf,
  ownValue,
  placeholdersIn,
  renderText,
  tagsIn,
  templatesOf,
  variableOf,
} from "../render.ts";
import { checkPack, createCopyRuntime, namespaceLocales, referenceContent } from "../runtime.ts";

/** What an app or a package checks: its namespaces and the packs it registers. */
export interface CatalogSubject {
  readonly namespaces: readonly CopyNamespace[];
  readonly packs?: readonly TranslationPack[];
}

/** One locale of one namespace, wherever it comes from. */
interface LocaleView {
  readonly ns: CopyNamespace;
  readonly locale: string;
  readonly origin: "base" | "translation" | "pack";
  readonly messages: unknown;
  readonly content: unknown;
}

function isRecord(v: unknown): v is Readonly<Record<string, unknown>> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isStringRecord(v: unknown): v is Readonly<Record<string, string>> {
  return isRecord(v) && Object.values(v).every((x) => typeof x === "string");
}

/** The value as a message source, when it has the shape of one. */
function asSource(v: unknown): MessageSource | undefined {
  if (typeof v === "string") return v;
  if (!isRecord(v)) return undefined;
  const { plural, forms, select, cases, rich } = v;
  if (typeof plural === "string" && isStringRecord(forms) && typeof forms.other === "string")
    return { plural, forms: { ...forms, other: forms.other } };
  if (typeof select === "string" && isStringRecord(cases)) return { select, cases };
  if (typeof rich === "string") return { rich };
  return undefined;
}

function viewsOf(subject: CatalogSubject): LocaleView[] {
  const packs = subject.packs ?? [];
  return subject.namespaces.flatMap((ns): LocaleView[] => [
    {
      ns,
      locale: ns.baseLocale,
      origin: "base",
      messages: ns.messages,
      content: ns.content?.[ns.baseLocale],
    },
    ...Object.entries(ns.translations).map(
      ([locale, messages]): LocaleView => ({
        ns,
        locale,
        origin: "translation",
        messages,
        content: ns.content?.[locale],
      }),
    ),
    ...packs
      .filter((p) => p.ns === ns.id)
      .map(
        (p): LocaleView => ({
          ns,
          locale: p.locale,
          origin: "pack",
          messages: p.messages,
          content: p.content ?? ns.content?.[p.locale],
        }),
      ),
  ]);
}

/** Each key of a view with its source and the base locale's source. */
function* pairs(
  view: LocaleView,
): Generator<{ key: string; base: MessageSource; own: MessageSource }> {
  if (!isRecord(view.messages)) return;
  for (const [key, base] of Object.entries(view.ns.messages)) {
    const own = asSource(ownValue(view.messages, key));
    if (own !== undefined) yield { key, base, own };
  }
}

function where(view: LocaleView, key?: string): string {
  const at = `${view.ns.id} ${view.locale}${view.origin === "pack" ? " (pack)" : ""}`;
  return key === undefined ? at : `${at} ${key}`;
}

function sortedUnique(xs: readonly string[]): string[] {
  return [...new Set(xs)].toSorted();
}

function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

function placeholderSet(source: MessageSource): string[] {
  return sortedUnique(templatesOf(source).flatMap(placeholdersIn));
}

function tagList(source: MessageSource): string[] {
  return kindOf(source) === "rich" ? templatesOf(source).flatMap(tagsIn).toSorted() : [];
}

/** Arguments that fill every placeholder and pick a defined plural form and select case. */
function sampleArgs(source: MessageSource): Readonly<Record<string, ArgValue>> {
  const args: Record<string, ArgValue> = {};
  for (const name of placeholderSet(source)) args[name] = `${name}-value`;
  if (typeof source !== "string" && "plural" in source) args[source.plural] = 2;
  if (typeof source !== "string" && "select" in source) {
    const [first] = Object.keys(source.cases);
    if (first !== undefined) args[source.select] = first;
  }
  return args;
}

/** Empty, blank or padded with spaces. */
function badString(s: string): boolean {
  return s.trim() === "" || s.trim() !== s;
}

function listProblems(subject: CatalogSubject, check: (view: LocaleView) => string[]): string[] {
  return viewsOf(subject).flatMap(check);
}

export const catalogContract: Contract<CatalogSubject> = defineContract<CatalogSubject>("catalog", [
  {
    name: "every pack names a registered namespace and fits its catalog",
    run(subject, ctx) {
      const byId = new Map(subject.namespaces.map((ns) => [ns.id, ns]));
      const seen = new Set<string>();
      const problems: string[] = [];
      for (const pack of subject.packs ?? []) {
        const checked = checkPack(byId.get(pack.ns), pack);
        if (!checked.ok) problems.push(checked.error.message);
        const slot = `${pack.ns} ${pack.locale}`;
        if (seen.has(slot)) problems.push(`two packs translate ${slot}`);
        seen.add(slot);
      }
      ctx.equal(problems, [], "pack problems");
    },
  },
  {
    name: "every built-in locale has every key of the catalog, no other key, each a message",
    run(subject, ctx) {
      const problems = listProblems(subject, (view) => {
        if (view.origin === "pack") return []; // checked with its namespace by the case above
        if (view.origin === "base")
          return Object.entries(view.ns.messages)
            .filter(([, source]) => asSource(source) === undefined)
            .map(([key]) => `${where(view, key)}: not a message`);
        if (!isRecord(view.messages)) return [`${where(view)}: the messages are not an object`];
        const messages = view.messages;
        return packMessageProblems(view.ns, messages).map((key) => {
          if (!Object.hasOwn(view.ns.messages, key))
            return `${where(view, key)}: a key the base locale lacks`;
          if (!Object.hasOwn(messages, key)) return `${where(view, key)}: missing`;
          return `${where(view, key)}: not the base locale's kind, variable or cases`;
        });
      });
      ctx.equal(problems, [], "key problems");
    },
  },
  {
    name: "placeholders match the base locale in every locale, and braces appear only in them",
    run(subject, ctx) {
      const problems = listProblems(subject, (view) =>
        [...pairs(view)].flatMap(({ key, base, own }) => {
          const out: string[] = [];
          if (templatesOf(own).some(hasStrayBrace))
            out.push(`${where(view, key)}: a brace outside a {placeholder}`);
          const want = placeholderSet(base);
          const got = placeholderSet(own);
          if (!sameList(want, got))
            out.push(
              `${where(view, key)}: placeholders {${got.join(",")}}, base has {${want.join(",")}}`,
            );
          if (kindOf(own) !== kindOf(base) || variableOf(own) !== variableOf(base))
            out.push(`${where(view, key)}: a ${kindOf(own)} message, base is a ${kindOf(base)}`);
          return out;
        }),
      );
      ctx.equal(problems, [], "placeholder problems");
    },
  },
  {
    name: "rich tags match the base locale in every locale and are well formed",
    run(subject, ctx) {
      const problems = listProblems(subject, (view) =>
        [...pairs(view)].flatMap(({ key, base, own }) => {
          if (kindOf(own) !== "rich") return [];
          const out: string[] = [];
          if (templatesOf(own).some(hasStrayTag))
            out.push(`${where(view, key)}: an unclosed, nested or stray tag`);
          const want = tagList(base);
          const got = tagList(own);
          if (!sameList(want, got))
            out.push(`${where(view, key)}: tags <${got.join(",")}>, base has <${want.join(",")}>`);
          return out;
        }),
      );
      ctx.equal(problems, [], "rich tag problems");
    },
  },
  {
    name: "plural forms are exactly the locale's plural categories",
    run(subject, ctx) {
      const problems = listProblems(subject, (view) =>
        [...pairs(view)].flatMap(({ key, own }) => {
          if (typeof own === "string" || !("plural" in own)) return [];
          const want = [...pluralRules(view.locale).resolvedOptions().pluralCategories].toSorted();
          const got = Object.keys(own.forms).toSorted();
          return sameList(want, got)
            ? []
            : [`${where(view, key)}: forms ${got.join(",")}, the locale has ${want.join(",")}`];
        }),
      );
      ctx.equal(problems, [], "plural form problems");
    },
  },
  {
    name: "select cases are the same in every locale",
    run(subject, ctx) {
      const problems = listProblems(subject, (view) =>
        [...pairs(view)].flatMap(({ key, base, own }) => {
          if (typeof base === "string" || !("select" in base)) return [];
          const want = Object.keys(base.cases).toSorted();
          if (want.length === 0) return [`${where(view, key)}: a select without cases`];
          const got =
            typeof own !== "string" && "select" in own ? Object.keys(own.cases).toSorted() : [];
          return sameList(want, got)
            ? []
            : [`${where(view, key)}: cases ${got.join(",")}, base has ${want.join(",")}`];
        }),
      );
      ctx.equal(problems, [], "select case problems");
    },
  },
  {
    name: "content is complete and has one structure in every locale",
    run(subject, ctx) {
      const problems: string[] = [];
      const views = viewsOf(subject);
      for (const view of views) {
        const reference = referenceContent(view.ns);
        if (reference === undefined) {
          if (view.content !== undefined)
            problems.push(`${where(view)}: content for a namespace without content`);
          continue;
        }
        if (view.content === undefined) {
          problems.push(`${where(view)}: no content`);
          continue;
        }
        for (const path of contentProblems(reference, view.content))
          problems.push(`${where(view)}: ${path} differs from the base locale`);
      }
      for (const ns of subject.namespaces) {
        const locales = new Set(views.filter((v) => v.ns === ns).map((v) => v.locale));
        for (const locale of Object.keys(ns.content ?? {}))
          if (!locales.has(locale)) problems.push(`${ns.id} ${locale}: content without messages`);
      }
      ctx.equal(problems, [], "content problems");
    },
  },
  {
    name: "no string is empty or padded with spaces",
    run(subject, ctx) {
      const problems = listProblems(subject, (view) => [
        ...[...pairs(view)]
          .filter(({ own }) => templatesOf(own).some(badString))
          .map(({ key }) => `${where(view, key)}: an empty or padded string`),
        ...contentStrings(view.content)
          .filter(({ text }) => badString(text))
          .map(({ path }) => `${where(view)}: ${path} is empty or padded`),
      ]);
      ctx.equal(problems, [], "string problems");
    },
  },
  {
    name: "every namespace serves the same locales",
    run(subject, ctx) {
      const served = subject.namespaces.map((ns) => ({
        ns,
        locales: new Set(namespaceLocales(ns, subject.packs)),
      }));
      const all = sortedUnique(served.flatMap((s) => [...s.locales]));
      const problems = served.flatMap(({ ns, locales }) =>
        all.filter((l) => !locales.has(l)).map((l) => `${ns.id}: no ${l}`),
      );
      ctx.equal(problems, [], "locale problems");
    },
  },
  {
    name: "every locale resolves, and a registered pack is what the runtime serves",
    run(subject, ctx) {
      const packs = subject.packs ?? [];
      const problems: string[] = [];
      for (const view of viewsOf(subject)) {
        const own = packs.filter((p) => p.ns === view.ns.id);
        const runtime = createCopyRuntime({
          namespaces: [view.ns],
          packs: own,
          locale: view.locale,
        });
        if (!runtime.ok) {
          problems.push(`${where(view)}: ${runtime.error.message}`);
          continue;
        }
        // A pack replaces the built-in messages of its locale, so a built-in view is served only
        // where no pack exists for it.
        const replaced = view.origin !== "pack" && own.some((p) => p.locale === view.locale);
        if (replaced) continue;
        for (const { key, base, own: source } of pairs(view)) {
          const args = sampleArgs(base);
          const want = renderText(source, args, view.locale);
          const got = runtime.value.text({ ns: view.ns.id, key, args });
          if (got !== want)
            problems.push(`${where(view, key)}: served "${got}", expected "${want}"`);
        }
      }
      ctx.equal(problems, [], "resolution problems");
    },
  },
]);
