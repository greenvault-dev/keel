// Typed message catalogs, translation packs, locale negotiation, the runtime that resolves labels, and
// the Formatter. Neutral: Intl and nothing else from the platform.
export {
  type ArgsOf,
  type ArgsTuple,
  type ArgValue,
  type Catalog,
  type CopyDefinition,
  type CopyNamespace,
  type DataLabel,
  defineCopy,
  isLabel,
  isMessageRef,
  type Label,
  type MessageRef,
  type MessageSource,
  msg,
  PLURAL_CATEGORIES,
  type Placeholders,
  type PluralCategory,
  type PluralForms,
  type SelectCases,
  type Translation,
  type TranslationOf,
  type TranslationPack,
  translate,
} from "./catalog.ts";
export {
  createFormatter,
  type Formatter,
  type FormatterOptions,
  LIST_STYLES,
  type ListStyle,
  TIME_STYLES,
  type TimeStyle,
} from "./formatter.ts";
export {
  canonicalLocale,
  type LocaleChoice,
  type LocaleStore,
  localeChoiceSchema,
  negotiateLocale,
} from "./locale.ts";
export type { RichSegment } from "./render.ts";
export {
  type Copy,
  type CopyFailure,
  CopyFailures,
  type CopyRuntime,
  type CopyRuntimeOptions,
  createCopyRuntime,
  supportedLocales,
} from "./runtime.ts";
