// The fake LocaleStore: the choice in memory, copied in and out like a store that serialises it.
import type { LocaleChoice, LocaleStore } from "../locale.ts";

/** A store holding `init` (default: nothing). Each call returns an independent store. */
export function memoryLocaleStore(init?: LocaleChoice): LocaleStore {
  let stored: LocaleChoice | null = init === undefined ? null : { locale: init.locale };
  return {
    load: async () => (stored === null ? null : { locale: stored.locale }),
    save: async (c) => {
      stored = { locale: c.locale };
    },
  };
}
