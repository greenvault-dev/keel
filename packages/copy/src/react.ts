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
import { type LocaleChoice, type LocaleStore, negotiateLocale } from "./locale.ts";
import { type Copy, type CopyRuntime, createCopyRuntime, supportedLocales } from "./runtime.ts";

export interface CopyProviderProps {
  readonly namespaces: readonly CopyNamespace[];
  readonly packs?: readonly TranslationPack[];
  /** The locale used when nothing the person asks for is supported. It must be supported. */
  readonly defaultLocale: string;
  /** Where the person's choice persists. Read once, when the provider mounts. */
  readonly store?: LocaleStore;
  /** Receives a store read that failed or held no valid choice. */
  readonly onStoreError?: (e: unknown) => void;
  /** The clock for relative times. Default: base's systemClock. */
  readonly clock?: Pick<Clock, "now">;
  /** The platform's languages, most preferred first, for the choice "system". Default: Intl's locale. */
  readonly systemLocales?: () => readonly string[];
  readonly children?: ReactNode;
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
 * because a pack is broken or the default locale is unsupported, is a bug and throws.
 */
export function CopyProvider(p: CopyProviderProps): ReactElement {
  const { namespaces, packs, defaultLocale, store, onStoreError, children } = p;
  const [session] = useState(() => createChoiceSession(store, onStoreError));
  const [fallbackClock] = useState(() => systemClock());
  const snap = useSyncExternalStore(session.subscribe, session.snapshot, session.snapshot);
  useEffect(() => {
    void session.load();
  }, [session]);

  const supported = useMemo(() => supportedLocales(namespaces, packs), [namespaces, packs]);
  const systemLocales = p.systemLocales ?? platformLocales;
  const requested = snap.choice.locale === "system" ? systemLocales() : [snap.choice.locale];
  const locale = negotiateLocale(requested, supported, defaultLocale);

  const runtime = useMemo(() => {
    const built = createCopyRuntime(
      packs === undefined ? { namespaces, locale } : { namespaces, packs, locale },
    );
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
      locale: {
        locale,
        choice: snap.choice,
        supported,
        ready: snap.ready,
        setLocale: (c) => session.set(c),
      },
    }),
    [runtime, formatter, locale, snap, supported, session],
  );
  return createElement(CopyContext, { value }, children);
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
