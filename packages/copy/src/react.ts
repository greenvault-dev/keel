// The React binding: one provider resolves the locale, builds the runtime and the Formatter, and the
// hooks hand them to components. Written with createElement, so it needs no JSX setting.
import { type Clock, systemClock } from "@keel-kit/base";
import { InvariantError } from "@keel-kit/result/invariant";
import {
  createContext,
  createElement,
  type ReactElement,
  type ReactNode,
  useContext,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import type { Catalog, CopyNamespace, TranslationPack } from "./catalog.ts";
import { createChoiceSession } from "./choice.ts";
import { createFormatter, type Formatter } from "./formatter.ts";
import { canonicalLocale, type LocaleChoice, type LocaleStore, negotiateLocale } from "./locale.ts";
import { type Copy, type CopyRuntime, createCopyRuntime, supportedLocales } from "./runtime.ts";
import { sameItems } from "./same-items.ts";

/**
 * Optional props accept `undefined` as well as absence, so a wrapper can pass its own optional props
 * through under `exactOptionalPropertyTypes`.
 */
export interface CopyProviderProps {
  /**
   * Every namespace the app shows. Compared item by item on each render, so an inline array is fine;
   * the runtime is rebuilt only when a namespace or a pack is added, removed or replaced.
   */
  readonly namespaces: readonly CopyNamespace[];
  readonly packs?: readonly TranslationPack[] | undefined;
  /**
   * The locale used when nothing the person asks for is supported. Every namespace must serve it, with
   * the packs: otherwise the provider throws an InvariantError on every render, whatever the person's
   * languages.
   */
  readonly defaultLocale: string;
  /** Where the person's choice persists. Read once, when the provider mounts. */
  readonly store?: LocaleStore | undefined;
  /** Receives a store read that failed or held no valid choice. */
  readonly onStoreError?: ((e: unknown) => void) | undefined;
  /** The clock for relative times. Default: base's systemClock. */
  readonly clock?: Pick<Clock, "now"> | undefined;
  /** The platform's languages, most preferred first, for the choice "system". Default: Intl's locale. */
  readonly systemLocales?: (() => readonly string[]) | undefined;
  readonly children?: ReactNode | undefined;
}

/** The resolved locale, the person's choice and the way to change it. */
export interface LocaleState {
  readonly locale: string;
  readonly choice: LocaleChoice;
  readonly supported: readonly string[];
  /** False until the stored choice has been read; a boot gate can wait for it. */
  readonly ready: boolean;
  setLocale(c: LocaleChoice): Promise<void>;
}

/** Turns labels into text or segments in the provider's locale. */
export type LabelResolver = Pick<CopyRuntime, "text" | "segments">;

interface CopyContextValue {
  readonly runtime: CopyRuntime;
  readonly formatter: Formatter;
  readonly locale: LocaleState;
}

const CopyContext = createContext<CopyContextValue | null>(null);

const platformLocales = (): readonly string[] => [Intl.DateTimeFormat().resolvedOptions().locale];

/**
 * Provides copy to its children. The locale is negotiated from the person's choice (or the platform's
 * languages for "system") against the locales every namespace serves. A runtime that cannot be built,
 * because a pack is broken or the default locale is not served by every namespace, is a bug and throws
 * an InvariantError while rendering, on every render.
 */
export function CopyProvider(p: CopyProviderProps): ReactElement {
  const { defaultLocale, store, onStoreError, children } = p;
  const namespaces = useSameItems(p.namespaces);
  const packs = useSameItems(p.packs ?? NO_PACKS);
  const [session] = useState(() => createChoiceSession(store, onStoreError));
  const [fallbackClock] = useState(() => systemClock());
  const snap = useSyncExternalStore(session.subscribe, session.snapshot, session.snapshot);
  useEffect(() => {
    void session.load();
  }, [session]);

  const supported = useMemo(() => supportedLocales(namespaces, packs), [namespaces, packs]);
  // Checked on every render, not only when negotiation falls through to the default: an unsupported
  // default must fail on the developer's machine, not only for a person whose languages are unsupported.
  if (namespaces.length > 0 && !supported.includes(defaultLocale))
    throw new InvariantError(`CopyProvider: ${unsupportedDefault(defaultLocale, supported)}`);
  const systemLocales = p.systemLocales ?? platformLocales;
  const requested = snap.choice.locale === "system" ? systemLocales() : [snap.choice.locale];
  const locale = negotiateLocale(requested, supported, defaultLocale);

  const runtime = useMemo(() => {
    const built = createCopyRuntime({ namespaces, packs, locale });
    if (!built.ok)
      throw new InvariantError(`CopyProvider: ${built.error.message}`, { cause: built.error });
    return built.value;
  }, [namespaces, packs, locale]);
  const clock = p.clock ?? fallbackClock;
  const formatter = useMemo(() => createFormatter(locale, clock), [locale, clock]);
  const value = useMemo(
    (): CopyContextValue => ({
      runtime,
      formatter,
      locale: { locale, choice: snap.choice, supported, ready: snap.ready, setLocale: session.set },
    }),
    [runtime, formatter, locale, snap, supported, session],
  );
  return createElement(CopyContext, { value }, children);
}

const NO_PACKS: readonly TranslationPack[] = [];

function unsupportedDefault(defaultLocale: string, supported: readonly string[]): string {
  const canonical = canonicalLocale(defaultLocale);
  const hint =
    canonical === undefined
      ? "; it is not a BCP 47 tag"
      : canonical === defaultLocale
        ? ""
        : `; locale tags are canonical, so write "${canonical}"`;
  const served = supported.length === 0 ? "no locale" : supported.join(", ");
  return `the default locale "${defaultLocale}" is not served by every namespace${hint} (every namespace serves: ${served})`;
}

/**
 * The list from the last render while it holds the same items in the same order, so an inline array
 * keeps the runtime, the hooks' values and `setLocale` stable across renders.
 */
function useSameItems<T>(items: readonly T[]): readonly T[] {
  const [kept, setKept] = useState(items);
  if (sameItems(kept, items)) return kept;
  setKept(items);
  return items;
}

function useCopyContext(hook: string): CopyContextValue {
  const value = useContext(CopyContext);
  if (value === null) throw new InvariantError(`${hook} is used outside a CopyProvider`);
  return value;
}

/** One namespace in the provider's locale. The namespace must be registered with the provider. */
export function useCopy<C extends Catalog, T>(ns: CopyNamespace<string, C, T>): Copy<C, T> {
  const { runtime } = useCopyContext("useCopy");
  return useMemo(() => runtime.bind(ns), [runtime, ns]);
}

/** Resolves any Label: `text(label)` for plain text, `segments(label)` for rich slots. */
export function useLabel(): LabelResolver {
  return useCopyContext("useLabel").runtime;
}

export function useLocale(): LocaleState {
  return useCopyContext("useLocale").locale;
}

/** The Formatter of the provider's locale. */
export function useFormatter(): Formatter {
  return useCopyContext("useFormatter").formatter;
}
