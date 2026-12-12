// The person's locale choice over time: "system" until the store has been read, then the stored
// choice, then whatever the person picks. A pick made before the store answers wins over the answer.
import { InvariantError } from "@keel-kit/result/invariant";
import {
  canonicalLocale,
  type LocaleChoice,
  type LocaleStore,
  localeChoiceSchema,
} from "./locale.ts";

export interface ChoiceSnapshot {
  readonly choice: LocaleChoice;
  /** True once the stored choice has been read, or at once without a store. */
  readonly ready: boolean;
}

export interface ChoiceSession {
  readonly snapshot: () => ChoiceSnapshot;
  readonly subscribe: (listener: () => void) => () => void;
  /** Reads the store once; later calls return the first read. A failed read leaves "system". */
  readonly load: () => Promise<void>;
  /**
   * Switches at once, then saves after every earlier save has finished, so the stored choice is the
   * latest pick. Rejects with the store's error when this pick's save fails.
   */
  readonly set: (c: LocaleChoice) => Promise<void>;
}

const SYSTEM: LocaleChoice = { locale: "system" };

function invalidChoice(c: LocaleChoice): string {
  const canonical = canonicalLocale(c.locale);
  return canonical === undefined
    ? `setLocale: "${c.locale}" is neither a BCP 47 locale tag nor "system"`
    : `setLocale: "${c.locale}" is not a canonical locale tag; write "${canonical}" (canonicalLocale gives it)`;
}

export function createChoiceSession(
  store: LocaleStore | undefined,
  onStoreError?: (e: unknown) => void,
): ChoiceSession {
  let snap: ChoiceSnapshot = { choice: SYSTEM, ready: store === undefined };
  let picked = false;
  let loading: Promise<void> | undefined;
  // The tail of the save queue. It never rejects: each caller gets its own save's outcome.
  let saving: Promise<void> = Promise.resolve();
  const listeners = new Set<() => void>();
  const publish = (next: ChoiceSnapshot): void => {
    snap = next;
    for (const l of listeners) l();
  };
  const read = async (s: LocaleStore): Promise<void> => {
    let stored: LocaleChoice | null = null;
    try {
      const raw = await s.load();
      const parsed = localeChoiceSchema.safeParse(raw);
      if (raw !== null && !parsed.success) onStoreError?.(parsed.error);
      if (parsed.success) stored = parsed.data;
    } catch (e) {
      onStoreError?.(e);
    }
    publish({ choice: picked || stored === null ? snap.choice : stored, ready: true });
  };
  return {
    snapshot: () => snap,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    load: () => {
      if (store === undefined) return Promise.resolve();
      loading ??= read(store);
      return loading;
    },
    set: async (c) => {
      if (!localeChoiceSchema.safeParse(c).success) throw new InvariantError(invalidChoice(c));
      picked = true;
      publish({ choice: { locale: c.locale }, ready: snap.ready });
      if (store === undefined) return;
      const saved = saving.then(() => store.save({ locale: c.locale }));
      saving = saved.catch(() => {});
      await saved;
    },
  };
}
